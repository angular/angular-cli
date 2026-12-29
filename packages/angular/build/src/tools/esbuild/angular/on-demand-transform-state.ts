/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type { Metafile, OutputFile, PartialMessage } from 'esbuild';
import { normalize } from 'node:path';
import type { WebWorkerFileProcessor } from '../../angular/transformers/web-worker-transformer';
import { rewriteForBazel } from './rewrite-bazel-paths';

export interface AdditionalBuildResult {
  outputFiles?: OutputFile[];
  metafile?: Metafile;
  errors?: PartialMessage[];
}

export interface OnDemandBuildResult extends AdditionalBuildResult {
  warnings?: PartialMessage[];
}

interface TransformedFile {
  readonly watchFiles: readonly string[];
  readonly parseWarnings: readonly PartialMessage[];
}

interface ResultEntry {
  /** Files (TypeScript or template) that caused the result to be generated. */
  readonly sources: Set<string>;
  result: OnDemandBuildResult;
}

function normalizeFile(file: string): string {
  return rewriteForBazel(normalize(file));
}

/**
 * Tracks the side results (stylesheets, web workers, and diagnostics) of on-demand file transforms.
 *
 * Transformed code is cached and shared between the bundles of a build, so a bundle may use a file
 * that was transformed by another bundle or by an earlier build. Results are retained until their
 * source is invalidated and each bundle collects the results of the files that it loaded.
 */
export class OnDemandTransformState {
  /** Bundles web workers with the options of the primary (browser) build. */
  processWebWorker: WebWorkerFileProcessor | undefined;

  readonly #files = new Map<string, TransformedFile>();
  readonly #results = new Map<string, ResultEntry>();
  readonly #claims = new Map<string, object>();
  readonly #pending = new Map<string, Promise<string | undefined>>();

  /** Runs a transform, sharing any transform of the same file that is already in progress. */
  transform(file: string, action: () => Promise<string | undefined>): Promise<string | undefined> {
    const key = normalizeFile(file);
    let pending = this.#pending.get(key);
    if (!pending) {
      pending = action().finally(() => this.#pending.delete(key));
      this.#pending.set(key, pending);
    }

    return pending;
  }

  recordFile(file: string, transformed: TransformedFile): void {
    this.#files.set(normalizeFile(file), transformed);
  }

  /** Files that the most recent successful transform of a file depended on. */
  getWatchFiles(file: string): readonly string[] {
    return this.#files.get(normalizeFile(file))?.watchFiles ?? [];
  }

  recordResult(key: string, source: string, result: OnDemandBuildResult): void {
    const normalizedKey = normalize(key);
    const entry = this.#results.get(normalizedKey);
    if (entry) {
      entry.sources.add(normalizeFile(source));
      entry.result = result;
    } else {
      this.#results.set(normalizedKey, { sources: new Set([normalizeFile(source)]), result });
    }
  }

  /** Allows a new primary build to claim results before any other bundle. */
  resetClaims(): void {
    this.#claims.clear();
  }

  clear(): void {
    this.#files.clear();
    this.#results.clear();
    this.#claims.clear();
  }

  /**
   * Removes the results affected by a set of modified files.
   * @returns The files that must be transformed again.
   */
  invalidate(modifiedFiles: Iterable<string>): Set<string> {
    const modified = new Set<string>();
    for (const file of modifiedFiles) {
      const normalized = normalize(file);
      modified.add(normalized);
      modified.add(rewriteForBazel(normalized));
    }

    const invalidated = new Set(modified);
    for (const [key, { sources }] of this.#results) {
      if (modified.has(key)) {
        sources.forEach((source) => invalidated.add(source));
      }
    }

    // Use a copy so that the result does not depend on the order in which files were recorded.
    const changedDependencies = new Set(invalidated);
    for (const [file, { watchFiles }] of this.#files) {
      if (watchFiles.some((watchFile) => changedDependencies.has(normalizeFile(watchFile)))) {
        invalidated.add(file);
      }
    }

    for (const [key, { sources }] of this.#results) {
      for (const source of sources) {
        if (invalidated.has(source)) {
          sources.delete(source);
        }
      }
      if (sources.size === 0) {
        this.#results.delete(key);
      }
    }

    // Dependencies are retained so that they can be restored if the next transform fails.
    for (const file of invalidated) {
      const transformed = this.#files.get(file);
      if (transformed?.parseWarnings.length) {
        this.#files.set(file, { ...transformed, parseWarnings: [] });
      }
    }

    return invalidated;
  }

  /**
   * Collects the results for the files loaded by a bundle, including results from cached transforms.
   * A result is only provided to the first bundle that collects it to avoid duplicate output.
   */
  collect(
    consumer: object,
    loadedFiles: Iterable<string>,
  ): { results: OnDemandBuildResult[]; parseWarnings: PartialMessage[] } {
    for (const [key, claimant] of this.#claims) {
      if (claimant === consumer) {
        this.#claims.delete(key);
      }
    }

    const results: OnDemandBuildResult[] = [];
    const parseWarnings: PartialMessage[] = [];

    // Styles within an external template use the template as the source instead of the component.
    const activeSources = new Set<string>();
    for (const loadedFile of loadedFiles) {
      const file = normalizeFile(loadedFile);
      activeSources.add(file);

      const transformed = this.#files.get(file);
      if (!transformed) {
        continue;
      }
      transformed.watchFiles.forEach((watchFile) => activeSources.add(normalizeFile(watchFile)));
      if (transformed.parseWarnings.length > 0 && this.#claim(`parse:${file}`, consumer)) {
        parseWarnings.push(...transformed.parseWarnings);
      }
    }

    for (const [key, { sources, result }] of this.#results) {
      if (!sources.isDisjointFrom(activeSources) && this.#claim(`result:${key}`, consumer)) {
        results.push(result);
      }
    }

    return { results, parseWarnings };
  }

  #claim(key: string, consumer: object): boolean {
    if (this.#claims.has(key)) {
      return false;
    }
    this.#claims.set(key, consumer);

    return true;
  }
}
