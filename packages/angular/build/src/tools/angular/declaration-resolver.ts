/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, posix, relative, resolve } from 'node:path';
import { toPosixPath } from '../../utils/path';

export interface DeclarationResolverOptions {
  /** Package export conditions to match in addition to `types`, `import`, and `default`. */
  conditions?: readonly string[];

  /** Whether to return paths as they are found instead of resolving symbolic links. */
  preserveSymlinks?: boolean;
}

/** The fields of a `package.json` file that are used to locate declaration files. */
interface PackageManifest {
  name?: unknown;
  exports?: unknown;
  types?: unknown;
  typings?: unknown;
  main?: unknown;
  module?: unknown;
  browser?: unknown;
  es2015?: unknown;
  es2020?: unknown;
}

interface ParsedPackageSpecifier {
  name: string;
  subpath: string;
}

const DECLARATION_EXTENSIONS = ['.d.ts', '.d.mts', '.d.cts'] as const;

/** The declaration file extension that corresponds to each JavaScript file extension. */
const DECLARATION_EXTENSION_BY_SOURCE: ReadonlyMap<string, string> = new Map([
  ['.js', '.d.ts'],
  ['.jsx', '.d.ts'],
  ['.mjs', '.d.mts'],
  ['.cjs', '.d.cts'],
]);

/** Matches an export target that would resolve to a location outside of its package. */
const INVALID_TARGET_SEGMENT = /(?:^|[\\/])(?:\.{1,2}|node_modules)(?:[\\/]|$)/i;

/**
 * Locates the TypeScript declaration file for a module specifier without the use of TypeScript.
 *
 * A bundler resolves a package to its JavaScript code, or leaves the specifier unresolved when
 * the package is external, but the Angular metadata of a library is in its declaration files.
 * Package specifiers are resolved through the `exports`, `types`, `typings`, and `main` fields of
 * the `package.json` file. Relative specifiers are resolved for imports between declaration files,
 * which name the JavaScript file that a declaration file describes (e.g., `./chunk.js`).
 *
 * The `typesVersions` field, the `imports` field, and `@types` packages are not supported.
 */
export class DeclarationResolver {
  readonly #conditions: ReadonlySet<string>;
  readonly #preserveSymlinks: boolean;
  readonly #manifests = new Map<string, Promise<PackageManifest | undefined>>();

  constructor(options: DeclarationResolverOptions = {}) {
    this.#conditions = new Set(['types', 'import', ...(options.conditions ?? [])]);
    this.#preserveSymlinks = !!options.preserveSymlinks;
  }

  /**
   * Releases the cached `package.json` content. Should be called when installed packages may
   * have changed.
   */
  clear(): void {
    this.#manifests.clear();
  }

  /**
   * Resolves a module specifier to the absolute path of its declaration file.
   * @param specifier The module specifier of an import.
   * @param importer The absolute path of the file that contains the import.
   * @returns The path of the declaration file, or `undefined` if one is not found.
   */
  async resolve(specifier: string, importer: string): Promise<string | undefined> {
    const directory = dirname(importer);

    let declaration: string | undefined;
    if (isPathSpecifier(specifier)) {
      declaration = await this.#resolvePath(resolve(directory, specifier));
    } else if (!specifier.startsWith('#')) {
      declaration = await this.#resolvePackage(specifier, directory);
    }

    return this.#toRealPath(declaration);
  }

  /**
   * Resolves a JavaScript file that a bundler has already located to its declaration file. This
   * supports specifiers that only the bundler can interpret, such as path mappings and the
   * `imports` field, and packages that are not within a `node_modules` directory.
   * @param file The absolute path of the JavaScript file.
   * @param specifier The module specifier that the bundler resolved to the file.
   * @returns The path of the declaration file, or `undefined` if one is not found.
   */
  async resolveFromFile(file: string, specifier: string): Promise<string | undefined> {
    // A path names the file itself while any other specifier may name the entry point of a package
    const declaration = isPathSpecifier(specifier)
      ? ((await this.#resolveFile(file)) ?? (await this.#resolveOwningPackage(file)))
      : ((await this.#resolveOwningPackage(file, parsePackageSpecifier(specifier))) ??
        (await this.#resolveFile(file)));

    return this.#toRealPath(declaration);
  }

  async #toRealPath(declaration: string | undefined): Promise<string | undefined> {
    return declaration === undefined || this.#preserveSymlinks
      ? declaration
      : realpath(declaration);
  }

  /**
   * Resolves the declaration file of a package entry point from its JavaScript file. The subpath
   * of the specifier is used if it names the package; Otherwise, the subpath is found by matching
   * the file to the entry points that the package defines.
   */
  async #resolveOwningPackage(
    file: string,
    parsed?: ParsedPackageSpecifier,
  ): Promise<string | undefined> {
    let current: string | undefined = dirname(file);
    while (current !== undefined && basename(current) !== 'node_modules') {
      const manifest = await this.#readManifest(current);
      // A nested `package.json` without a name only configures the files within its directory
      if (typeof manifest?.name === 'string') {
        if (manifest.name === parsed?.name) {
          const declaration = await this.#resolvePackageSubpath(current, manifest, parsed.subpath);
          if (declaration) {
            return declaration;
          }
        }

        const subpath = findPackageSubpath(manifest, toPosixPath(relative(current, file)));

        return subpath === undefined
          ? undefined
          : this.#resolvePackageSubpath(current, manifest, subpath);
      }

      const parent = dirname(current);
      current = parent === current ? undefined : parent;
    }

    return undefined;
  }

  /**
   * Resolves a package specifier against the enclosing package's own `exports` (self-reference)
   * or from the closest `node_modules` directory that contains it.
   */
  async #resolvePackage(specifier: string, directory: string): Promise<string | undefined> {
    const parsed = parsePackageSpecifier(specifier);
    if (!parsed) {
      return undefined;
    }

    const self = await this.#resolvePackageSelf(parsed, directory);
    if (self !== undefined) {
      return self ?? undefined;
    }

    let current: string | undefined = directory;
    while (current !== undefined) {
      const packageDirectory = join(current, 'node_modules', parsed.name);
      const manifest = await this.#readManifest(packageDirectory);
      if (manifest) {
        return this.#resolvePackageSubpath(packageDirectory, manifest, parsed.subpath);
      }

      const parent = dirname(current);
      current = parent === current ? undefined : parent;
    }

    return undefined;
  }

  /**
   * Resolves a self-referencing package specifier using the nearest enclosing `package.json`
   * whose `name` matches and that defines `exports`.
   * @returns The declaration path, `null` when the enclosing package matches but does not export a
   * matching declaration file, or `undefined` when no enclosing package matches.
   */
  async #resolvePackageSelf(
    parsed: ParsedPackageSpecifier,
    directory: string,
  ): Promise<string | null | undefined> {
    let current: string | undefined = directory;
    while (current !== undefined && basename(current) !== 'node_modules') {
      const manifest = await this.#readManifest(current);
      if (manifest) {
        if (
          manifest.name !== parsed.name ||
          manifest.exports === undefined ||
          manifest.exports === null
        ) {
          return undefined;
        }

        return (await this.#resolvePackageSubpath(current, manifest, parsed.subpath)) ?? null;
      }

      const parent = dirname(current);
      current = parent === current ? undefined : parent;
    }

    return undefined;
  }

  async #resolvePackageSubpath(
    packageDirectory: string,
    manifest: PackageManifest,
    subpath: string,
  ): Promise<string | undefined> {
    if (manifest.exports !== undefined && manifest.exports !== null) {
      // The `exports` field is the only way into a package that defines it.
      return resolvePackageExports(manifest.exports, subpath, this.#conditions, (target) =>
        this.#resolveFile(join(packageDirectory, target)),
      );
    }

    return subpath === '.'
      ? this.#resolveDirectory(packageDirectory)
      : this.#resolvePath(join(packageDirectory, subpath));
  }

  /** Resolves a path that may omit the file extension or refer to a directory. */
  async #resolvePath(path: string): Promise<string | undefined> {
    return (await this.#resolveWithExtensions(path)) ?? this.#resolveDirectory(path);
  }

  /** Resolves a directory through its `package.json` file or its index file. */
  async #resolveDirectory(directory: string): Promise<string | undefined> {
    const manifest = await this.#readManifest(directory);
    for (const field of [manifest?.types, manifest?.typings, manifest?.main]) {
      if (typeof field !== 'string' || !field) {
        continue;
      }

      const fieldPath = join(directory, field);
      const declaration =
        (await this.#resolveWithExtensions(fieldPath)) ??
        (await this.#resolveWithExtensions(join(fieldPath, 'index')));
      if (declaration) {
        return declaration;
      }
    }

    return this.#resolveWithExtensions(join(directory, 'index'));
  }

  /** Resolves a path that may omit the file extension. */
  async #resolveWithExtensions(path: string): Promise<string | undefined> {
    const declaration = await this.#resolveFile(path);
    if (declaration) {
      return declaration;
    }

    for (const extension of DECLARATION_EXTENSIONS) {
      if (await isFile(path + extension)) {
        return path + extension;
      }
    }

    return undefined;
  }

  /**
   * Resolves the path of a declaration file to itself and the path of a JavaScript file to the
   * declaration file that is next to it.
   */
  async #resolveFile(file: string): Promise<string | undefined> {
    let declaration: string | undefined;
    if (DECLARATION_EXTENSIONS.some((extension) => file.endsWith(extension))) {
      declaration = file;
    } else {
      const extension = extname(file);
      const declarationExtension = DECLARATION_EXTENSION_BY_SOURCE.get(extension);
      if (declarationExtension) {
        declaration = file.slice(0, -extension.length) + declarationExtension;
      }
    }

    return declaration !== undefined && (await isFile(declaration)) ? declaration : undefined;
  }

  #readManifest(directory: string): Promise<PackageManifest | undefined> {
    const file = join(directory, 'package.json');
    let manifest = this.#manifests.get(file);
    if (manifest === undefined) {
      manifest = readManifest(file);
      this.#manifests.set(file, manifest);
    }

    return manifest;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPathSpecifier(specifier: string): boolean {
  return (
    specifier === '.' ||
    specifier === '..' ||
    specifier.startsWith('./') ||
    specifier.startsWith('../') ||
    isAbsolute(specifier)
  );
}

/**
 * Splits a package specifier into the package name and the subpath within the package. The
 * subpath uses the form of an `exports` field key (e.g., `.` or `./testing`).
 */
function parsePackageSpecifier(specifier: string): ParsedPackageSpecifier | undefined {
  const segments = specifier.split('/');
  const nameLength = specifier.startsWith('@') ? 2 : 1;
  const nameSegments = segments.slice(0, nameLength);
  if (
    nameSegments.length < nameLength ||
    nameSegments.includes('') ||
    segments.some((segment) => segment === '.' || segment === '..' || segment.includes('\\'))
  ) {
    return undefined;
  }

  const rest = segments.slice(nameLength).join('/');

  return { name: nameSegments.join('/'), subpath: rest ? `./${rest}` : '.' };
}

/**
 * Resolves a package subpath through the value of an `exports` field.
 * @returns The resolved declaration file path, or `undefined` if the package does not export a
 * matching declaration file for the conditions.
 */
async function resolvePackageExports(
  exports: unknown,
  subpath: string,
  conditions: ReadonlySet<string>,
  resolveFile: (target: string) => Promise<string | undefined>,
): Promise<string | undefined> {
  if (!isRecord(exports) || !Object.keys(exports).some((key) => key.startsWith('.'))) {
    // A value without subpath keys is shorthand for the root of the package
    return subpath === '.'
      ? ((await resolveExportTarget(exports, undefined, conditions, resolveFile)) ?? undefined)
      : undefined;
  }

  if (!subpath.includes('*') && Object.hasOwn(exports, subpath)) {
    return (
      (await resolveExportTarget(exports[subpath], undefined, conditions, resolveFile)) ?? undefined
    );
  }

  // Find the pattern key with the longest prefix. The longest key is used if prefixes are equal.
  let patternKey: string | undefined;
  let patternPrefixLength = -1;
  for (const key of Object.keys(exports)) {
    const wildcard = key.indexOf('*');
    if (wildcard === -1 || wildcard !== key.lastIndexOf('*')) {
      continue;
    }

    // The wildcard must match at least one character
    if (
      subpath.length < key.length ||
      !subpath.startsWith(key.slice(0, wildcard)) ||
      !subpath.endsWith(key.slice(wildcard + 1))
    ) {
      continue;
    }

    if (
      patternKey === undefined ||
      wildcard > patternPrefixLength ||
      (wildcard === patternPrefixLength && key.length > patternKey.length)
    ) {
      patternKey = key;
      patternPrefixLength = wildcard;
    }
  }

  if (patternKey === undefined) {
    return undefined;
  }

  const suffixLength = patternKey.length - patternPrefixLength - 1;
  const match = subpath.slice(patternPrefixLength, subpath.length - suffixLength);

  return (
    (await resolveExportTarget(exports[patternKey], match, conditions, resolveFile)) ?? undefined
  );
}

/**
 * Resolves an `exports` field target, which is a path, a list of fallback targets, or an object
 * of targets by condition.
 * @returns The resolved declaration file path, `null` when explicitly excluded by a `null` target,
 * or `undefined` when no matching target resolves to a declaration file.
 */
async function resolveExportTarget(
  target: unknown,
  patternMatch: string | undefined,
  conditions: ReadonlySet<string>,
  resolveFile: (target: string) => Promise<string | undefined>,
): Promise<string | null | undefined> {
  if (target === null) {
    return null;
  }

  if (typeof target === 'string') {
    const path = patternMatch === undefined ? target : target.replaceAll('*', () => patternMatch);
    if (!path.startsWith('./') || INVALID_TARGET_SEGMENT.test(path.slice(2))) {
      return undefined;
    }

    return resolveFile(path);
  }

  if (Array.isArray(target)) {
    for (const item of target) {
      const resolved = await resolveExportTarget(item, patternMatch, conditions, resolveFile);
      if (resolved !== undefined) {
        return resolved;
      }
    }
  } else if (isRecord(target)) {
    // Conditions are matched in the order that the package defines them
    for (const [condition, value] of Object.entries(target)) {
      if (condition !== 'default' && !conditions.has(condition)) {
        continue;
      }

      const resolved = await resolveExportTarget(value, patternMatch, conditions, resolveFile);
      if (resolved !== undefined) {
        return resolved;
      }
    }
  }

  return undefined;
}

/**
 * Finds the subpath that a package uses to expose one of its files.
 * @param file The path of the file relative to the package with POSIX separators.
 * @returns The subpath, or `undefined` if the file is not an entry point of the package.
 */
function findPackageSubpath(manifest: PackageManifest, file: string): string | undefined {
  const { exports } = manifest;
  if (exports === undefined || exports === null) {
    const { es2020, es2015, browser, module, main = 'index.js' } = manifest;
    const isEntryPoint = [es2020, es2015, browser, module, main].some((field) => {
      if (typeof field !== 'string' || !field) {
        return false;
      }
      const path = posix.normalize(field);

      return [path, `${path}.js`, posix.join(path, 'index.js')].includes(file);
    });

    return isEntryPoint ? '.' : undefined;
  }

  const target = `./${file}`;
  if (!isRecord(exports) || !Object.keys(exports).some((key) => key.startsWith('.'))) {
    return collectExportTargets(exports).includes(target) ? '.' : undefined;
  }

  let patternSubpath: string | undefined;
  for (const [key, value] of Object.entries(exports)) {
    const targets = collectExportTargets(value);
    if (!key.includes('*')) {
      if (targets.includes(target)) {
        return key;
      }
      continue;
    }

    // An exact subpath takes precedence over a pattern regardless of their order
    if (patternSubpath !== undefined) {
      continue;
    }
    for (const pattern of targets) {
      const [prefix, suffix, ...rest] = pattern.split('*');
      if (
        suffix !== undefined &&
        rest.length === 0 &&
        target.length > prefix.length + suffix.length &&
        target.startsWith(prefix) &&
        target.endsWith(suffix)
      ) {
        const match = target.slice(prefix.length, target.length - suffix.length);
        patternSubpath = key.replace('*', () => match);
        break;
      }
    }
  }

  return patternSubpath;
}

/** Collects every path that an `exports` field target can resolve to under any condition. */
function collectExportTargets(target: unknown): string[] {
  if (typeof target === 'string') {
    return [target];
  }

  if (Array.isArray(target)) {
    return target.flatMap(collectExportTargets);
  }

  return isRecord(target) ? Object.values(target).flatMap(collectExportTargets) : [];
}

/** Reads a `package.json` file. A file that is missing or is not valid is not a package. */
async function readManifest(file: string): Promise<PackageManifest | undefined> {
  try {
    const manifest: unknown = JSON.parse(await readFile(file, 'utf-8'));

    return isRecord(manifest) ? manifest : undefined;
  } catch {
    return undefined;
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}
