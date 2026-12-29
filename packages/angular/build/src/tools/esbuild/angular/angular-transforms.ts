/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type { BuildFailure, PartialMessage, PluginBuild } from 'esbuild';
import assert from 'node:assert';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { canonicalizePath, toPosixPath } from '../../../utils/path';
import type { AngularTransformOptions } from '../../angular/transformers/transform';
import type { FileReferenceTracker } from './file-reference-tracker';
import type { AdditionalBuildResult, OnDemandTransformState } from './on-demand-transform-state';

export type { AdditionalBuildResult };

export interface AngularCodeTransformConfig {
  readonly build: PluginBuild;
  readonly sourcemap: boolean | 'external';
  readonly jit?: boolean;
  readonly browserOnlyBuild?: boolean;
  readonly additionalResults: Map<string, AdditionalBuildResult>;
  readonly referencedFileTracker: FileReferenceTracker;

  /** When provided, web worker results are recorded here instead of in `additionalResults`. */
  readonly onDemandState?: OnDemandTransformState;
}

interface PendingWorkerResult {
  workerCodePath: string;
  referencedFiles: string[];
  result: AdditionalBuildResult;
  warnings: PartialMessage[];
}

/**
 * Coordinates the esbuild-backed host callbacks (`build.resolve` for lazy routes and async
 * `build.esbuild.build` with per-build deduplication for web workers) supplied to
 * `transformAngularCode`.
 */
export class AngularCodeTransforms {
  readonly #build: PluginBuild;
  readonly #sourcemap: boolean | 'external';
  readonly #jit: boolean;
  readonly #browserOnlyBuild: boolean;
  readonly #additionalResults: Map<string, AdditionalBuildResult>;
  readonly #referencedFileTracker: FileReferenceTracker;
  readonly #onDemandState: OnDemandTransformState | undefined;
  readonly #basePath: string;
  #pendingWorkers = new Map<string, Promise<PendingWorkerResult>>();

  constructor(config: AngularCodeTransformConfig) {
    this.#build = config.build;
    this.#sourcemap = config.sourcemap;
    this.#jit = !!config.jit;
    this.#browserOnlyBuild = !!config.browserOnlyBuild;
    this.#additionalResults = config.additionalResults;
    this.#referencedFileTracker = config.referencedFileTracker;
    this.#onDemandState = config.onDemandState;
    this.#basePath = toPosixPath(config.build.initialOptions.absWorkingDir ?? process.cwd());
  }

  /**
   * Clears per-build deduplication state. Should be called at the start of each primary build.
   */
  reset(): void {
    this.#pendingWorkers = new Map();
  }

  /**
   * Creates {@link AngularTransformOptions} wired to this plugin build's resolver and worker bundler.
   * @param isJavaScript Whether the code to transform has already been transpiled to JavaScript.
   * @param onWarnings Receives the warnings of each bundled web worker.
   * @param onParseFailure Receives a warning for each file with transforms skipped due to a parse failure.
   */
  createOptions(
    isJavaScript: boolean,
    onWarnings: (warnings: PartialMessage[]) => void,
    onParseFailure?: (warning: PartialMessage) => void,
  ): AngularTransformOptions {
    return {
      isJavaScript,
      sourcemap: !!this.#sourcemap,
      replaceBootstrap: !this.#jit,
      processWebWorker: (workerFile, containingFile) =>
        this.#processWebWorker(workerFile, containingFile, onWarnings),
      lazyRoutes: this.#browserOnlyBuild
        ? undefined
        : {
            basePath: this.#basePath,
            resolveModule: (specifier, containingFile) =>
              this.#resolveLazyRoute(specifier, containingFile),
          },
      onParseFailure,
    };
  }

  async #resolveLazyRoute(specifier: string, containingFile: string): Promise<string | undefined> {
    const resolved = await this.#build.resolve(specifier, {
      kind: 'dynamic-import',
      importer: containingFile,
      resolveDir: dirname(containingFile),
    });
    if (
      resolved.errors.length > 0 ||
      resolved.external ||
      resolved.namespace !== 'file' ||
      !resolved.path
    ) {
      return undefined;
    }

    return toPosixPath(resolved.path);
  }

  async #processWebWorker(
    workerFile: string,
    containingFile: string,
    onWarnings: (warnings: PartialMessage[]) => void,
  ): Promise<string> {
    const fullWorkerPath = join(dirname(containingFile), workerFile);
    let pending = this.#pendingWorkers.get(fullWorkerPath);
    if (!pending) {
      pending = this.#bundleAndRecordWorker(workerFile, fullWorkerPath, onWarnings);
      this.#pendingWorkers.set(fullWorkerPath, pending);
    }

    const { workerCodePath, referencedFiles, result, warnings } = await pending;
    this.#referencedFileTracker.add(containingFile, referencedFiles);
    this.#onDemandState?.recordResult(fullWorkerPath, containingFile, { ...result, warnings });

    return workerCodePath;
  }

  async #bundleAndRecordWorker(
    workerFile: string,
    fullWorkerPath: string,
    onWarnings: (warnings: PartialMessage[]) => void,
  ): Promise<PendingWorkerResult> {
    const absWorkingDir = this.#build.initialOptions.absWorkingDir ?? '';
    const workerResult = await bundleWebWorker(this.#build, this.#sourcemap, fullWorkerPath);
    if (workerResult.warnings.length > 0) {
      onWarnings(workerResult.warnings);
    }

    if (workerResult.errors.length > 0) {
      // Track worker file errors to allow rebuilds on changes.
      const referencedFiles = workerResult.errors
        .map((error) => error.location?.file)
        .filter((file): file is string => !!file)
        .map((file) => join(absWorkingDir, file));
      const result = { errors: workerResult.errors };
      if (!this.#onDemandState) {
        this.#additionalResults.set(fullWorkerPath, result);
      }

      // Return the original path if the build failed.
      return {
        workerCodePath: workerFile,
        referencedFiles,
        result,
        warnings: workerResult.warnings,
      };
    }

    assert('outputFiles' in workerResult, 'Invalid web worker bundle result.');
    const result = {
      outputFiles: workerResult.outputFiles,
      metafile: workerResult.metafile,
    };
    if (!this.#onDemandState) {
      this.#additionalResults.set(fullWorkerPath, result);
    }

    const referencedFiles = Object.keys(workerResult.metafile.inputs).map((input) =>
      join(absWorkingDir, input),
    );

    // Return bundled worker file entry name to be used in the built output.
    const workerCodeFile = workerResult.outputFiles.find((file) =>
      /^worker-[A-Z0-9]{8}\.[cm]?js$/.test(basename(file.path)),
    );
    assert(workerCodeFile, 'Web Worker bundled code file should always be present.');
    const workerCodePath = relative(
      this.#build.initialOptions.outdir ?? '',
      workerCodeFile.path,
    ).replaceAll('\\', '/');

    return { workerCodePath, referencedFiles, result, warnings: workerResult.warnings };
  }
}

/**
 * Filters out deferred parse-skip warnings for files that already have a build or TypeScript
 * diagnostic error, avoiding duplicate warnings on real syntax errors while still surfacing
 * warnings when a file is accepted downstream but rejected by `oxc-parser`.
 */
export function filterUnsuppressedParseWarnings(
  warnings: readonly PartialMessage[],
  errors: readonly PartialMessage[],
  absWorkingDir: string,
  fileReplacements?: Record<string, string>,
): PartialMessage[] {
  if (warnings.length === 0) {
    return [];
  }

  const normalizeFile = (file: string): string => {
    const normalized = resolve(absWorkingDir, file);

    return canonicalizePath(toPosixPath(fileReplacements?.[normalized] ?? normalized));
  };

  const errorFiles = new Set<string>();
  for (const error of errors) {
    if (error.location?.file) {
      errorFiles.add(normalizeFile(error.location.file));
    }
  }

  return warnings.filter((warning) => {
    const file = warning.location?.file;

    return !file || !errorFiles.has(normalizeFile(file));
  });
}

async function bundleWebWorker(
  build: PluginBuild,
  sourcemap: boolean | 'external',
  workerFile: string,
) {
  try {
    return await build.esbuild.build({
      ...build.initialOptions,
      platform: 'browser',
      write: false,
      bundle: true,
      metafile: true,
      format: 'esm',
      entryNames: 'worker-[hash]',
      chunkNames: 'worker-chunk-[hash]',
      entryPoints: [workerFile],
      sourcemap,
      // Zone.js is not used in Web workers so no need to disable
      supported: undefined,
      // Avoid inheriting application build plugins (e.g., the Angular compiler plugin).
      plugins: undefined,
    });
  } catch (error) {
    if (error && typeof error === 'object' && 'errors' in error && 'warnings' in error) {
      return error as BuildFailure;
    }
    throw error;
  }
}
