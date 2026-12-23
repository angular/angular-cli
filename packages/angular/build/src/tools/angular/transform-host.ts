/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, join, normalize } from 'node:path';
import {
  type AngularHostOptions,
  type AngularHostResolveKind,
  hasTypeScriptExtension,
} from './angular-host';
import { DeclarationResolver } from './declaration-resolver';

// TODO: Replace these structural types with `import type` from `@angular/compiler/analysis`
// once the package version containing that entry point is adopted.
export type IdKind = 'path' | 'virtual';
export type ModuleFormat = 'ts' | 'tsx' | 'dts' | 'js' | 'jsx';

export interface HostItemError {
  error: string;
}

export interface ResolveRequest {
  importer: string;
  specifier: string;
  kind: 'import' | 're-export' | 'dynamic-import' | 'type-import';
  typeOnly: boolean;
  attributes?: Record<string, string>;
}

export interface ResolveResult {
  id: string;
  idKind: IdKind;
  format?: ModuleFormat;
  external?: boolean;
  code?: string;
}

export interface ResourceRequest {
  containingFile: string;
  url: string;
  kind: 'template' | 'style';
}

export interface ResourceResolveResult {
  id: string;
  idKind?: IdKind;
  code?: string;
}

export interface LoadRequest {
  id: string;
  kind: 'module' | 'template' | 'style';
  external: boolean;
}

export interface LoadResult {
  code: string;
  format?: ModuleFormat;
}

export interface AnalyzerHost {
  resolve(
    requests: readonly ResolveRequest[],
  ): Promise<ReadonlyArray<ResolveResult | HostItemError | null>>;
  load(requests: readonly LoadRequest[]): Promise<ReadonlyArray<LoadResult | HostItemError | null>>;
  resolveResource?(
    requests: readonly ResourceRequest[],
  ): Promise<ReadonlyArray<ResourceResolveResult | HostItemError | null>>;
}

const DECLARATION_FILE_REGEXP = /\.d\.[cm]?ts$/i;
const JAVASCRIPT_FILE_REGEXP = /\.[cm]?jsx?$/i;
const NODE_MODULES_REGEXP = /[/\\]node_modules[/\\]/;

export type TransformAnalyzerHostOptions = Pick<AngularHostOptions, 'resolve' | 'fileReplacements'>;

/**
 * Adapts {@link AngularHostOptions} and {@link DeclarationResolver} to the batched
 * {@link AnalyzerHost} contract used by the Angular preprocessor's WebAssembly analyzer.
 *
 * Module specifiers are resolved through the bundler's `resolve` callback, with
 * `fileReplacements` applied afterward. JavaScript files, external modules, `.d.ts`-only modules,
 * and imports originating from the declaration files of installed packages are resolved to
 * declaration files via {@link DeclarationResolver} without invoking TypeScript. A JavaScript file
 * outside of `node_modules` that has no declaration file is resolved to itself.
 */
export class TransformAnalyzerHost implements AnalyzerHost {
  readonly #declarationResolver: DeclarationResolver;
  readonly #fileContents = new Map<string, string>();
  #resolve!: NonNullable<AngularHostOptions['resolve']>;
  #fileReplacements = new Map<string, string>();

  constructor(
    hostOptions: TransformAnalyzerHostOptions,
    declarationResolver: DeclarationResolver = new DeclarationResolver(),
  ) {
    this.#declarationResolver = declarationResolver;
    this.setHostOptions(hostOptions);
  }

  /**
   * Replaces the active build's host options. Must be called at the start of each build when the
   * host is reused across incremental rebuilds so callbacks do not close over a finished build.
   */
  setHostOptions(hostOptions: TransformAnalyzerHostOptions): void {
    if (!hostOptions.resolve) {
      throw new Error(
        'Transform compilation requires a module resolve callback on AngularHostOptions.',
      );
    }

    this.#resolve = hostOptions.resolve;
    this.#fileReplacements = new Map();
    if (hostOptions.fileReplacements) {
      for (const [source, replacement] of Object.entries(hostOptions.fileReplacements)) {
        this.#fileReplacements.set(normalize(source), normalize(replacement));
      }
    }
  }

  /** Returns the cached text of a previously loaded file, if available. */
  getFileContent(filePath: string): string | undefined {
    return this.#fileContents.get(normalize(filePath));
  }

  /**
   * Evicts modified files from the content cache and clears cached `package.json` manifests when
   * any `package.json` file changed.
   */
  invalidate(files: Iterable<string>): void {
    let clearDeclarations = false;
    for (const file of files) {
      const normalized = normalize(file);
      this.#fileContents.delete(normalized);
      if (basename(normalized) === 'package.json') {
        clearDeclarations = true;
      }
    }

    if (clearDeclarations) {
      this.#declarationResolver.clear();
    }
  }

  /** Releases all cached file contents and `package.json` manifests. */
  clear(): void {
    this.#fileContents.clear();
    this.#declarationResolver.clear();
  }

  resolve(
    requests: readonly ResolveRequest[],
  ): Promise<ReadonlyArray<ResolveResult | HostItemError | null>> {
    return Promise.all(requests.map((request) => this.#resolveOne(request)));
  }

  resolveResource(
    requests: readonly ResourceRequest[],
  ): Promise<ReadonlyArray<ResourceResolveResult | HostItemError | null>> {
    return Promise.all(requests.map((request) => this.#resolveResourceOne(request)));
  }

  load(
    requests: readonly LoadRequest[],
  ): Promise<ReadonlyArray<LoadResult | HostItemError | null>> {
    return Promise.all(requests.map((request) => this.#loadOne(request)));
  }

  async #resolveOne(request: ResolveRequest): Promise<ResolveResult | null> {
    // The imports of an installed package's declaration files are only relevant to its declarations.
    // Other declaration files can also import source files and use the project's path mappings.
    if (
      DECLARATION_FILE_REGEXP.test(request.importer) &&
      NODE_MODULES_REGEXP.test(request.importer)
    ) {
      return this.#resolveDeclaration(request.specifier, request.importer);
    }

    const kind: AngularHostResolveKind =
      request.kind === 'dynamic-import' ? 'dynamic-import' : 'import-statement';
    const resolved = await this.#resolve(request.specifier, request.importer, kind);

    // The bundler skips `.d.ts`-only modules and does not provide a file for external modules.
    if (!resolved || resolved.external) {
      return this.#resolveDeclaration(request.specifier, request.importer);
    }

    const normalized = normalize(resolved.path);
    const replacement = this.#fileReplacements.get(normalized);
    const resolvedPath = replacement ?? normalized;
    const isInstalled = NODE_MODULES_REGEXP.test(resolvedPath);

    if (
      JAVASCRIPT_FILE_REGEXP.test(resolvedPath) ||
      (isInstalled && !DECLARATION_FILE_REGEXP.test(resolvedPath))
    ) {
      // The metadata of a library is in its declaration files. The resolved file is used first as
      // the specifier may be an alias or also match a different copy of the package.
      const specifier = replacement ?? request.specifier;
      const declaration = await this.#declarationResolver.resolveFromFile(resolvedPath, specifier);
      if (declaration) {
        return this.#createDeclarationResult(declaration);
      }

      const result = await this.#resolveDeclaration(specifier, request.importer);
      if (result || isInstalled) {
        return result;
      }
    }

    return this.#createResolveResult(resolvedPath);
  }

  async #resolveDeclaration(specifier: string, importer: string): Promise<ResolveResult | null> {
    const declaration = await this.#declarationResolver.resolve(specifier, importer);

    return declaration ? this.#createDeclarationResult(declaration) : null;
  }

  #createDeclarationResult(declaration: string): ResolveResult {
    const normalized = normalize(declaration);

    return this.#createResolveResult(this.#fileReplacements.get(normalized) ?? normalized);
  }

  /**
   * Creates the result for a file with any replacement already applied. The result is only based on
   * the path so that a file has the same identity regardless of the import that led to it.
   */
  #createResolveResult(path: string): ResolveResult {
    const result: ResolveResult = {
      id: path,
      idKind: 'path',
      external: NODE_MODULES_REGEXP.test(path),
    };
    if (DECLARATION_FILE_REGEXP.test(path)) {
      result.format = 'dts';
    }

    return result;
  }

  async #resolveResourceOne(request: ResourceRequest): Promise<ResourceResolveResult | null> {
    const resolvedPath = join(dirname(request.containingFile), request.url);

    // Reject TypeScript files used as component resources to avoid confusing downstream errors.
    if (hasTypeScriptExtension(resolvedPath) || !(await isFile(resolvedPath))) {
      return null;
    }

    return { id: resolvedPath, idKind: 'path' };
  }

  async #loadOne(request: LoadRequest): Promise<LoadResult | HostItemError | null> {
    // External stylesheets are read and bundled by the stylesheet bundler via `transformStylesheet`.
    if (request.kind === 'style') {
      return { code: '' };
    }

    const normalized = normalize(request.id);
    const cached = this.#fileContents.get(normalized);
    if (cached !== undefined) {
      return { code: cached };
    }

    try {
      let code = await readFile(normalized, 'utf-8');
      // Remove a leading byte order mark to match the behavior of TypeScript's `readFile`
      if (code.charCodeAt(0) === 0xfeff) {
        code = code.slice(1);
      }
      this.#fileContents.set(normalized, code);

      return { code };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return null;
      }

      return { error: error instanceof Error ? error.message : String(error) };
    }
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}
