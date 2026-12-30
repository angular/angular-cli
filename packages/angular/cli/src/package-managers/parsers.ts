/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

/**
 * @fileoverview This file contains the parser functions that are used to
 * interpret the output of various package manager commands. Separating these
 * into their own file improves modularity and allows for focused testing.
 */

import { stripVTControlCharacters } from 'node:util';
import { compare, valid, validRange } from 'semver';
import { ErrorInfo } from './error';
import { Logger } from './logger';
import { PackageManifest, PackageMetadata, ReleaseAgeExcludeMatcher } from './package-metadata';
import { InstalledPackage } from './package-tree';

const MAX_LOG_LENGTH = 1024;

function logStdout(stdout: string, logger?: Logger): void {
  if (!logger) {
    return;
  }

  let output = stdout;
  if (output.length > MAX_LOG_LENGTH) {
    output = `${output.slice(0, MAX_LOG_LENGTH)}... (truncated)`;
  }

  logger.debug(`  stdout:\n${output}`);
}

/**
 * A generator function that parses a string containing JSONL (newline-delimited JSON)
 * and yields each successfully parsed JSON object.
 * @param output The string output to parse.
 * @param logger An optional logger instance.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function* parseJsonLines(output: string, logger?: Logger): Generator<any> {
  for (const line of output.split('\n')) {
    if (!line.trim()) {
      continue;
    }
    try {
      yield JSON.parse(line);
    } catch (e) {
      logger?.debug(`  Ignoring non-JSON line: ${e}`);
    }
  }
}

interface NpmListDependency {
  version: string;
  path?: string;
  [key: string]: unknown;
}

/**
 * Parses the output of `npm list` or a compatible command.
 *
 * The expected JSON structure is:
 * ```json
 * {
 *   "dependencies": {
 *     "@angular/cli": {
 *       "version": "18.0.0",
 *       "path": "/path/to/project/node_modules/@angular/cli", // path is optional
 *       ... (other package.json properties)
 *     }
 *   }
 * }
 * ```
 *
 * @param stdout The standard output of the command.
 * @param logger An optional logger instance.
 * @returns A map of package names to their installed package details.
 */
interface NpmListProject {
  name?: string;
  dependencies?: Record<string, NpmListDependency>;
  devDependencies?: Record<string, NpmListDependency>;
  unsavedDependencies?: Record<string, NpmListDependency>;
}

export function parseNpmLikeDependencies(
  stdout: string,
  logger?: Logger,
  options?: { workspacePackageName?: string },
): Map<string, InstalledPackage> {
  logger?.debug(`Parsing npm-like dependency list...`);
  logStdout(stdout, logger);

  const dependencies = new Map<string, InstalledPackage>();
  if (!stdout) {
    logger?.debug('  stdout is empty. No dependencies found.');

    return dependencies;
  }

  const data = JSON.parse(stdout);
  const workspacePackageName = options?.workspacePackageName;

  let rootProject: NpmListProject | undefined;
  let subProject: NpmListProject | undefined;

  if (Array.isArray(data)) {
    rootProject = data[0];
    if (workspacePackageName) {
      subProject = data.find(
        (project) => (project as NpmListProject | undefined)?.name === workspacePackageName,
      );
    }
  } else {
    rootProject = data;
  }

  if (!rootProject || typeof rootProject !== 'object') {
    return dependencies;
  }

  // 1. Extract subproject dependencies first to prioritize them
  if (subProject) {
    const subprojectMaps = [
      subProject.dependencies,
      subProject.devDependencies,
      subProject.unsavedDependencies,
    ].filter((d) => !!d) as Record<string, NpmListDependency>[];

    for (const subprojectMap of subprojectMaps) {
      for (const [name, info] of Object.entries(subprojectMap)) {
        if (info && typeof info === 'object' && info.version) {
          dependencies.set(name, {
            name,
            version: info.version,
            path: info.path,
          });
        }
      }
    }
  } else if (workspacePackageName) {
    // Fallback to npm-like nested lookup inside the root project
    const rootDependencyMaps = [
      rootProject.dependencies,
      rootProject.devDependencies,
      rootProject.unsavedDependencies,
    ].filter((d) => !!d) as Record<string, NpmListDependency>[];

    for (const dependencyMap of rootDependencyMaps) {
      const info = dependencyMap[workspacePackageName];
      if (info && typeof info === 'object') {
        const nestedMaps = [
          info.dependencies,
          info.devDependencies,
          info.unsavedDependencies,
        ].filter((d) => !!d) as Record<string, NpmListDependency>[];

        for (const nestedMap of nestedMaps) {
          for (const [name, nestedInfo] of Object.entries(nestedMap)) {
            if (nestedInfo && typeof nestedInfo === 'object' && nestedInfo.version) {
              dependencies.set(name, {
                name,
                version: nestedInfo.version,
                path: nestedInfo.path,
              });
            }
          }
        }
      }
    }
  }

  // 2. Supplement with hoisted/root dependencies (without overwriting subproject dependencies)
  const rootDependencyMaps = [
    rootProject.dependencies,
    rootProject.devDependencies,
    rootProject.unsavedDependencies,
  ].filter((d) => !!d) as Record<string, NpmListDependency & { resolved?: string }>[];

  for (const dependencyMap of rootDependencyMaps) {
    for (const [name, info] of Object.entries(dependencyMap)) {
      if (!info || typeof info !== 'object') {
        continue;
      }

      // Exclude local monorepo workspace packages (which originate from a local file/dir
      // and contain nested dependency maps in the output of `npm list --depth=0`),
      // while preserving third-party packages installed from local paths.
      const isWorkspacePackage =
        info.resolved?.startsWith('file:') &&
        (!!info.dependencies || !!info.devDependencies || !!info.unsavedDependencies);

      if (info.version && !dependencies.has(name) && !isWorkspacePackage) {
        dependencies.set(name, {
          name,
          version: info.version,
          path: info.path,
        });
      }
    }
  }

  logger?.debug(`  Found ${dependencies.size} dependencies.`);

  return dependencies;
}

/**
 * Parses the output of `yarn list` (classic).
 *
 * The expected output is a JSON stream (JSONL), where each line is a JSON object.
 * The relevant object has a `type` of `'tree'` with a `data` property.
 * Yarn classic does not provide a path, so the `path` property will be `undefined`.
 *
 * ```json
 * {"type":"tree","data":{"trees":[{"name":"@angular/cli@18.0.0","children":[]}]}}
 * ```
 *
 * @param stdout The standard output of the command.
 * @param logger An optional logger instance.
 * @returns A map of package names to their installed package details.
 */
export function parseYarnClassicDependencies(
  stdout: string,
  logger?: Logger,
): Map<string, InstalledPackage> {
  logger?.debug(`Parsing yarn classic dependency list...`);
  logStdout(stdout, logger);

  const dependencies = new Map<string, InstalledPackage>();
  if (!stdout) {
    logger?.debug('  stdout is empty. No dependencies found.');

    return dependencies;
  }

  for (const json of parseJsonLines(stdout, logger)) {
    if (json.type === 'tree' && json.data?.trees) {
      for (const info of json.data.trees) {
        const lastAtIndex = info.name.lastIndexOf('@');
        const name = info.name.slice(0, lastAtIndex);
        const version = info.name.slice(lastAtIndex + 1);

        dependencies.set(name, {
          name,
          version,
        });
      }
    }
  }

  logger?.debug(`  Found ${dependencies.size} dependencies.`);

  return dependencies;
}

function isValidManifest(obj: unknown): obj is PackageManifest {
  if (typeof obj !== 'object' || obj === null) {
    return false;
  }

  const { name, version } = obj as Record<string, unknown>;

  return typeof name === 'string' && typeof version === 'string' && valid(version) !== null;
}

function isValidMetadata(obj: unknown): obj is PackageMetadata {
  if (typeof obj !== 'object' || obj === null) {
    return false;
  }

  const { name, versions, 'dist-tags': distTags } = obj as Record<string, unknown>;

  return (
    typeof name === 'string' &&
    Array.isArray(versions) &&
    typeof distTags === 'object' &&
    distTags !== null
  );
}

/**
 * Parses the output of `npm view` or a compatible command to get a package manifest.
 * @param stdout The standard output of the command.
 * @param logger An optional logger instance.
 * @returns The package manifest object.
 */
export function parseNpmLikeManifest(stdout: string, logger?: Logger): PackageManifest | null {
  logger?.debug(`Parsing npm-like manifest...`);
  logStdout(stdout, logger);

  if (!stdout) {
    logger?.debug('  stdout is empty. No manifest found.');

    return null;
  }

  const result = JSON.parse(stdout);

  // npm view returns an array of manifests if the query matches multiple versions
  // (e.g. when using a version range). We find the highest version to ensure
  // we get the latest relevant manifest, even if the output is not sorted.
  if (Array.isArray(result)) {
    let maxManifest: PackageManifest | null = null;

    for (const manifest of result) {
      if (!isValidManifest(manifest)) {
        logger?.debug(
          '  Skipping invalid manifest in array (missing name, version, or invalid SemVer).',
        );
        continue;
      }

      if (!maxManifest || compare(manifest.version, maxManifest.version) > 0) {
        maxManifest = manifest;
      }
    }

    if (!maxManifest) {
      logger?.debug('  No valid manifests found in the array.');
    }

    return maxManifest;
  }

  if (!isValidManifest(result)) {
    logger?.debug(
      '  Parsed JSON is not a valid manifest (missing name, version, or invalid SemVer).',
    );

    return null;
  }

  return result;
}

/**
 * Parses the output of `npm view` or a compatible command to get package metadata.
 * @param stdout The standard output of the command.
 * @param logger An optional logger instance.
 * @returns The package metadata object.
 */
export function parseNpmLikeMetadata(stdout: string, logger?: Logger): PackageMetadata | null {
  logger?.debug(`Parsing npm-like metadata...`);
  logStdout(stdout, logger);

  if (!stdout) {
    logger?.debug('  stdout is empty. No metadata found.');

    return null;
  }

  const result = JSON.parse(stdout);

  // npm 12+ `npm view --json` always returns an array of objects.
  if (Array.isArray(result)) {
    for (const item of result) {
      if (isValidMetadata(item)) {
        return item;
      }
    }

    logger?.debug('  No valid metadata found in the array.');

    return null;
  }

  if (!isValidMetadata(result)) {
    logger?.debug('  Parsed JSON is not valid metadata (missing name, versions, or dist-tags).');

    return null;
  }

  return result;
}

/**
 * Parses the output of `yarn info` (classic) to get a package manifest.
 *
 * When `yarn info --verbose` is used, the output is a JSONL stream. This function
 * iterates through the lines to find the object with `type: 'inspect'` which contains
 * the package manifest.
 *
 * For non-verbose output, it falls back to parsing a single JSON object.
 *
 * @param stdout The standard output of the command.
 * @param logger An optional logger instance.
 * @returns The package manifest object, or `null` if not found.
 */
export function parseYarnClassicManifest(stdout: string, logger?: Logger): PackageManifest | null {
  logger?.debug(`Parsing yarn classic manifest...`);
  logStdout(stdout, logger);

  if (!stdout) {
    logger?.debug('  stdout is empty. No manifest found.');

    return null;
  }

  // Yarn classic outputs JSONL. We need to find the relevant object.
  let manifest;
  for (const json of parseJsonLines(stdout, logger)) {
    // The manifest data is in a JSON object with type 'inspect'.
    if (json.type === 'inspect' && json.data) {
      manifest = json.data;
      break;
    }
  }

  if (!manifest) {
    logger?.debug('  Failed to find manifest in yarn classic output.');

    return null;
  }

  // Yarn classic removes any field with a falsy value
  // https://github.com/yarnpkg/yarn/blob/7cafa512a777048ce0b666080a24e80aae3d66a9/src/cli/commands/info.js#L26-L29
  // Add a default of 'false' for the `save` field when the `ng-add` object is present but does not have any fields.
  // There is a small chance this causes an incorrect value. However, the use of `ng-add` is rare and, in the cases
  // it is used, save is set to either a `false` literal or a truthy value. Special cases can be added for specific
  // packages if discovered.
  if (
    manifest['ng-add'] &&
    typeof manifest['ng-add'] === 'object' &&
    Object.keys(manifest['ng-add']).length === 0
  ) {
    manifest['ng-add'].save ??= false;
  }

  if (!isValidManifest(manifest)) {
    logger?.debug(
      '  Parsed JSON is not a valid manifest (missing name, version, or invalid SemVer).',
    );

    return null;
  }

  return manifest;
}

/**
 * Parses the output of `yarn npm info` (modern yarn) to get a package manifest.
 *
 * Modern yarn silently falls back to `latest` when a requested dist-tag does not exist.
 * When `options.version` is a dist-tag (not a valid SemVer range), this parser verifies
 * that the tag exists in the `dist-tags` output field and resolves to the returned manifest
 * version. The `dist-tags` field is always stripped from the returned manifest.
 *
 * NOTE: This only handles the dist-tag case. The equivalent fallback for SemVer versions and
 * ranges is handled for all package managers by `PackageManager.getRegistryManifest`.
 *
 * @param stdout The standard output of the command.
 * @param logger An optional logger instance.
 * @param options Optional context including the requested version or dist-tag.
 * @returns The package manifest object, or `null` if not found or if the requested
 * dist-tag could not be verified.
 */
export function parseYarnModernManifest(
  stdout: string,
  logger?: Logger,
  options?: { version?: string },
): PackageManifest | null {
  const parsed = parseNpmLikeManifest(stdout, logger);
  if (!parsed) {
    return null;
  }

  // Extract `dist-tags` (requested via `--fields` in the yarn descriptor) and omit it
  // from the returned `PackageManifest` so packument-level metadata does not leak out.
  const { 'dist-tags': distTags, ...manifest } = parsed as PackageManifest & {
    'dist-tags'?: unknown;
  };

  // SemVer versions and ranges are validated by `PackageManager.getRegistryManifest`.
  // When `requestedVersion` is not a valid SemVer range, treat it as a dist-tag and verify
  // that `yarn npm info` resolved that tag rather than silently falling back to `latest`.
  const requestedVersion = options?.version;
  if (requestedVersion === undefined || validRange(requestedVersion)) {
    return manifest;
  }

  // The yarn descriptor always requests `dist-tags`, so a missing or malformed field is
  // unexpected. Fail closed since the tag cannot be verified.
  if (!distTags || typeof distTags !== 'object' || Array.isArray(distTags)) {
    logger?.debug(
      `  Cannot verify requested dist-tag '${requestedVersion}': 'dist-tags' is missing or invalid.`,
    );

    return null;
  }

  // Use `Object.hasOwn` to avoid matching inherited `Object.prototype` keys (e.g., `toString`).
  const taggedVersion = Object.hasOwn(distTags, requestedVersion)
    ? (distTags as Record<string, unknown>)[requestedVersion]
    : undefined;

  // Reject if the tag does not exist in `dist-tags` or points to a different normalized
  // SemVer version than the manifest that was returned.
  if (typeof taggedVersion !== 'string' || valid(taggedVersion) !== valid(manifest.version)) {
    logger?.debug(
      `  Requested dist-tag '${requestedVersion}' does not match manifest version '${manifest.version}'.`,
    );

    return null;
  }

  return manifest;
}

/**
 * Parses the output of `yarn info` (classic) to get package metadata.
 * @param stdout The standard output of the command.
 * @param logger An optional logger instance.
 * @returns The package metadata object.
 */
export function parseYarnClassicMetadata(stdout: string, logger?: Logger): PackageMetadata | null {
  logger?.debug(`Parsing yarn classic metadata...`);
  logStdout(stdout, logger);

  if (!stdout) {
    logger?.debug('  stdout is empty. No metadata found.');

    return null;
  }

  // Yarn classic outputs JSONL. We need to find the relevant object.
  let metadata;
  for (const json of parseJsonLines(stdout, logger)) {
    // The metadata data is in a JSON object with type 'inspect'.
    if (json.type === 'inspect' && json.data) {
      metadata = json.data;
      break;
    }
  }

  if (!metadata) {
    logger?.debug('  Failed to find metadata in yarn classic output.');

    return null;
  }

  return metadata;
}

/**
 * Parses the `stdout` or `stderr` output of npm or pnpm to extract structured error information.
 * It is also used by `parseBunError` as a fallback for npm-compatible JSON error objects.
 *
 * This parser uses a multi-stage approach. It first attempts to parse the entire `output` as a
 * single JSON object, which is the standard for modern tools like pnpm and npm. If JSON
 * parsing fails, it falls back to a line-by-line regex-based approach to handle the plain
 * text output from older versions of npm.
 *
 * Example JSON output (pnpm):
 * ```json
 * {
 *   "code": "E404",
 *   "summary": "Not Found - GET https://registry.npmjs.org/@angular%2fnon-existent - Not found",
 *   "detail": "The requested resource '@angular/non-existent@*' could not be found or you do not have permission to access it."
 * }
 * ```
 *
 * Example text output (npm):
 * ```
 * npm error code E404
 * npm error 404 Not Found - GET https://registry.npmjs.org/@angular%2fnon-existent - Not found
 * ```
 *
 * @param output The standard output or standard error of the command.
 * @param logger An optional logger instance.
 * @returns An `ErrorInfo` object if parsing is successful, otherwise `null`.
 */
export function parseNpmLikeError(output: string, logger?: Logger): ErrorInfo | null {
  logger?.debug(`Parsing npm-like error output...`);
  logStdout(output, logger); // Log output for debugging purposes

  if (!output) {
    logger?.debug('  output is empty. No error found.');

    return null;
  }

  // Attempt to parse as JSON first (common for pnpm, npm 12, and the Bun JSON fallback)
  try {
    let jsonError = JSON.parse(output);
    if (Array.isArray(jsonError)) {
      jsonError = jsonError[0];
    }
    if (jsonError && typeof jsonError === 'object' && 'error' in jsonError) {
      jsonError = jsonError.error;
    }

    if (
      jsonError &&
      typeof jsonError.code === 'string' &&
      (typeof jsonError.summary === 'string' || typeof jsonError.message === 'string')
    ) {
      const summary = jsonError.summary || jsonError.message;
      logger?.debug(`  Successfully parsed JSON error with code '${jsonError.code}'.`);

      return {
        code: jsonError.code,
        summary,
        detail: jsonError.detail,
      };
    }
  } catch (e) {
    logger?.debug(`  Failed to parse output as JSON: ${e}. Attempting regex fallback.`);
    // Fallback to regex for plain text errors (common for npm)
  }

  // Regex for npm-like error codes (e.g., `npm ERR! code E404` or `npm error code E404`)
  const errorCodeMatch = output.match(/npm (ERR!|error) code (E\d{3}|[A-Z_]+)/);
  if (errorCodeMatch) {
    const code = errorCodeMatch[2]; // Capture group 2 is the actual error code
    let summary: string | undefined;

    // Find the most descriptive summary line (the line after `npm ERR! code ...` or `npm error code ...`).
    for (const line of output.split('\n')) {
      if (line.startsWith('npm ERR!') && !line.includes(' code ')) {
        summary = line.replace('npm ERR! ', '').trim();
        break;
      } else if (line.startsWith('npm error') && !line.includes(' code ')) {
        summary = line.replace('npm error ', '').trim();
        break;
      }
    }

    logger?.debug(`  Successfully parsed text error with code '${code}'.`);

    return {
      code,
      summary: summary || `Package manager error: ${code}`,
    };
  }

  logger?.debug('  Failed to parse npm-like error. No structured error found.');

  return null;
}

/**
 * Parses the `stdout` or `stderr` output of yarn classic to extract structured error information.
 *
 * This parser first attempts to find an HTTP status code (e.g., 404, 401) in the verbose output.
 * If found, it returns a standardized error code (`E${statusCode}`).
 * If no HTTP status code is found, it falls back to parsing generic JSON error lines.
 *
 * Example verbose output (with HTTP status code):
 * ```json
 * {"type":"verbose","data":"Request \"https://registry.npmjs.org/@angular%2fnon-existent\" finished with status code 404."}
 * ```
 *
 * Example generic JSON error output:
 * ```json
 * {"type":"error","data":"Received invalid response from npm."}
 * ```
 *
 * @param output The standard output or standard error of the command.
 * @param logger An optional logger instance.
 * @returns An `ErrorInfo` object if parsing is successful, otherwise `null`.
 */
export function parseYarnClassicError(output: string, logger?: Logger): ErrorInfo | null {
  logger?.debug(`Parsing yarn classic error output...`);
  logStdout(output, logger); // Log output for debugging purposes

  if (!output) {
    logger?.debug('  output is empty. No error found.');

    return null;
  }

  // First, check for any HTTP status code in the verbose output.
  const statusCodeMatch = output.match(/finished with status code (\d{3})/);
  if (statusCodeMatch) {
    const statusCode = Number(statusCodeMatch[1]);
    // Status codes in the 200-299 range are successful.
    if (statusCode < 200 || statusCode >= 300) {
      logger?.debug(`  Detected HTTP error status code '${statusCode}' in verbose output.`);

      return {
        code: `E${statusCode}`,
        summary: `Request failed with status code ${statusCode}.`,
      };
    }
  }

  // Fallback to the JSON error type if no HTTP status code is present.
  for (const json of parseJsonLines(output, logger)) {
    if (json.type === 'error' && typeof json.data === 'string') {
      const summary = json.data;
      logger?.debug(`  Successfully parsed generic yarn classic error.`);

      return {
        code: 'UNKNOWN_ERROR',
        summary,
      };
    }
  }

  logger?.debug('  Failed to parse yarn classic error. No structured error found.');

  return null;
}

/**
 * Parses the `stdout` or `stderr` output of modern yarn (v2+) to extract structured error information.
 *
 * Modern yarn reports errors as JSON lines, one per message line, which may include ANSI color codes
 * or OSC 8 hyperlinks when colors are enabled (e.g., in CI). The first line holds the summary, and
 * registry errors include the HTTP status, which is returned as a standardized error code (`E${statusCode}`).
 *
 * Example output (`yarn npm info <missing-package> --json`):
 * ```json
 * {"type":"error","name":35,"displayName":"YN0035","indent":"","data":"Package not found"}
 * {"type":"error","name":35,"displayName":"YN0035","indent":"","data":"  Response Code: 404 (Not Found)"}
 * ```
 *
 * @param output The standard output or standard error of the command.
 * @param logger An optional logger instance.
 * @returns An `ErrorInfo` object if parsing is successful, otherwise `null`.
 */
export function parseYarnModernError(output: string, logger?: Logger): ErrorInfo | null {
  logger?.debug(`Parsing modern yarn error output...`);
  logStdout(output, logger); // Log output for debugging purposes

  if (!output) {
    logger?.debug('  output is empty. No error found.');

    return null;
  }

  const messages: { code: string; data: string }[] = [];
  for (const json of parseJsonLines(output, logger)) {
    if (json?.type === 'error' && typeof json.data === 'string') {
      const displayName =
        typeof json.displayName === 'string'
          ? stripVTControlCharacters(json.displayName).trim()
          : '';
      messages.push({
        code: displayName || 'UNKNOWN_ERROR',
        data: stripVTControlCharacters(json.data),
      });
    }
  }

  if (messages.length === 0) {
    logger?.debug('  Failed to parse modern yarn error. No structured error found.');

    return null;
  }

  let statusCode: string | undefined;
  for (const { data } of messages) {
    const match = data.match(/^\s*Response Code:\s*(\d{3})\b/);
    if (match) {
      const numericCode = Number(match[1]);
      if (numericCode < 200 || numericCode >= 300) {
        statusCode = match[1];
        break;
      }
    }
  }

  const [first] = messages;
  const code = statusCode ? `E${statusCode}` : first.code;
  logger?.debug(`  Successfully parsed modern yarn error with code '${code}'.`);

  const [summary = `Package manager error: ${code}`, ...detailLines] = messages
    .flatMap(({ data }) => data.split('\n'))
    .map((line) => line.trim())
    .filter(Boolean);

  return {
    code,
    summary,
    detail: detailLines.join('\n') || undefined,
  };
}

/**
 * Known Bun JSON error messages that indicate a requested version or dist-tag does not exist.
 */
const BUN_NOT_FOUND_ERROR_PATTERN = /^(?:no matching version found|dist-tag not found)\b/i;

/**
 * Parses the `stdout` or `stderr` output of `bun` commands to extract structured error information.
 *
 * Handles flat JSON error payloads emitted on `stdout` by `bun pm view` (e.g., when a requested
 * version or dist-tag does not exist) as well as plain-text HTTP status errors emitted on `stderr`
 * (e.g., 404 Not Found). Other JSON error shapes are delegated to `parseNpmLikeError`.
 *
 * Example JSON error output:
 * ```json
 * { "error": "No matching version found", "version": "@angular/core@99.99.99" }
 * ```
 *
 * Example plain-text error output:
 * ```
 * 404 Not Found: https://registry.npmjs.org/@angular%2fnon-existent
 * ```
 *
 * @param output The standard output or standard error of the command.
 * @param logger An optional logger instance.
 * @returns An `ErrorInfo` object if parsing is successful, otherwise `null`.
 */
export function parseBunError(output: string, logger?: Logger): ErrorInfo | null {
  logger?.debug('Parsing Bun error output...');
  logStdout(output, logger);

  if (!output) {
    logger?.debug('  output is empty. No error found.');

    return null;
  }

  // 1. JSON output. Valid JSON is never a plain-text status line, so text matching is skipped.
  let parsed: unknown;
  let isJson = false;
  try {
    parsed = JSON.parse(output);
    isJson = true;
  } catch {
    // Not JSON. Fall back to plain-text error matching.
  }

  if (isJson) {
    // Only accept Bun's exact flat error shape (`error` with an optional `version`) to avoid
    // misinterpreting successful output, such as a dist-tags object containing an `error` tag.
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const { error, version, ...rest } = parsed as Record<string, unknown>;
      if (
        typeof error === 'string' &&
        (version === undefined || typeof version === 'string') &&
        Object.keys(rest).length === 0
      ) {
        const code = BUN_NOT_FOUND_ERROR_PATTERN.test(error) ? 'E404' : 'UNKNOWN_ERROR';
        const summary = version ? `${error}: ${version}` : error;
        logger?.debug(`  Successfully parsed Bun JSON error with code '${code}'.`);

        return { code, summary };
      }
    }

    // Fall back to npm-compatible JSON error objects (e.g., `{ "error": { "code": "E404", ... } }`).
    return parseNpmLikeError(output, logger);
  }

  // 2. Plain-text HTTP error status lines from `bun pm view`
  // (e.g., `404 Not Found: https://registry.npmjs.org/...`).
  const httpStatusMatch = output.match(/^([45]\d{2})\s+[^\r\n:]+:.+$/m);
  if (httpStatusMatch) {
    const code = `E${httpStatusMatch[1]}`;
    logger?.debug(`  Detected HTTP error status code '${httpStatusMatch[1]}' in Bun output.`);

    return {
      code,
      summary: httpStatusMatch[0].trim(),
    };
  }

  logger?.debug('  Failed to parse Bun error. No structured error found.');

  return null;
}

/**
 * Parses the output of `bun pm ls`.
 *
 * Bun does not support JSON output for `pm ls`. The output is a tree structure:
 * ```
 * /path/to/project node_modules (1084)
 * ├── @angular/core@20.3.15
 * ├── rxjs @7.8.2
 * └── zone.js @0.15.1
 * ```
 *
 * @param stdout The standard output of the command.
 * @param logger An optional logger instance.
 * @returns A map of package names to their installed package details.
 */
export function parseBunDependencies(
  stdout: string,
  logger?: Logger,
): Map<string, InstalledPackage> {
  logger?.debug('Parsing Bun dependency list...');
  logStdout(stdout, logger);

  const dependencies = new Map<string, InstalledPackage>();
  if (!stdout) {
    return dependencies;
  }

  const lines = stdout.split('\n');
  // Skip the first line (project info)
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) {
      continue;
    }

    // Remove tree structure characters
    const cleanLine = line.replace(/^[└├]──\s*/, '');

    // Parse name and version
    // Scoped: @angular/core@20.3.15
    // Unscoped: rxjs @7.8.2
    const match = cleanLine.match(/^(.+?)\s?@([^@\s]+)$/);
    if (match) {
      const name = match[1];
      const version = match[2];
      if (version.startsWith('workspace:')) {
        continue;
      }
      dependencies.set(name, { name, version });
    }
  }

  logger?.debug(`  Found ${dependencies.size} dependencies.`);

  return dependencies;
}

/**
 * Parses the output of `yarn info --name-only --json`.
 *
 * The expected output is a JSON stream (JSONL) of strings.
 * Each string represents a package locator.
 *
 * ```
 * "karma@npm:6.4.4"
 * "@angular/core@npm:20.3.15"
 * ```
 *
 * @param stdout The standard output of the command.
 * @param logger An optional logger instance.
 * @returns A map of package names to their installed package details.
 */
export function parseYarnModernDependencies(
  stdout: string,
  logger?: Logger,
): Map<string, InstalledPackage> {
  logger?.debug('Parsing Yarn Berry dependency list...');
  logStdout(stdout, logger);

  const dependencies = new Map<string, InstalledPackage>();
  if (!stdout) {
    return dependencies;
  }

  for (const json of parseJsonLines(stdout, logger)) {
    if (typeof json === 'string') {
      const match = json.match(/^(@?[^@]+)@(.+)$/);
      if (match) {
        const name = match[1];
        let version = match[2];

        // Handle "npm:" prefix
        if (version.startsWith('npm:')) {
          version = version.slice(4);
        }

        // Handle complex locators with embedded version metadata (e.g., "patch:...", "virtual:...")
        // Yarn Berry often appends metadata like "::version=x.y.z"
        const versionParamMatch = version.match(/::version=([^&]+)/);
        if (versionParamMatch) {
          version = versionParamMatch[1];
        }

        dependencies.set(name, { name, version });
      }
    }
  }

  logger?.debug(`  Found ${dependencies.size} dependencies.`);

  return dependencies;
}

/**
 * Parses the output of the pnpm minimum-release-age config command.
 * @param output The string output to parse (in minutes).
 * @param version The active package manager version string.
 * @returns The duration in milliseconds.
 */
export function parsePnpmReleaseAge(output: string, version: string): number {
  const value = output.trim();
  // If the setting is empty, or undefined/null string placeholder, no age limit is active.
  if (!value || value === 'undefined' || value === 'null') {
    // Starting with pnpm version 11, the default value for minimum-release-age is 24 hours (1440 minutes).
    // In prior versions, it defaulted to 0.
    const major = parseInt(version.split('.')[0], 10);
    if (major >= 11) {
      return 1440 * 60000;
    }

    return 0;
  }

  // PNPM config outputs duration values without a unit as minutes (e.g. 1440).
  const minutes = parseInt(value, 10);

  return isNaN(minutes) ? 0 : minutes * 60000;
}

/**
 * Parses the JSON output of the pnpm minimum-release-age-exclude config command.
 *
 * Each entry is a package name or a name pattern using `*` and `?` wildcards (e.g. `@scope/*`).
 * A package name can be followed by a union of exact versions (e.g. `foo@1.0.0 || 1.0.1`),
 * in which case only those versions are excluded.
 * @param output The JSON output to parse.
 * @returns A predicate that reports whether a package version is excluded from the release age gate.
 */
export function parsePnpmReleaseAgeExclude(output: string): ReleaseAgeExcludeMatcher {
  const value = output.trim();
  const parsed: unknown = !value || value === 'undefined' ? [] : JSON.parse(value);
  const entries = (Array.isArray(parsed) ? parsed : [parsed]).filter(
    (entry): entry is string => typeof entry === 'string',
  );

  const rules = entries.map((entry) => {
    const versionIndex = entry.indexOf('@', 1);
    const name = versionIndex === -1 ? entry : entry.slice(0, versionIndex);
    const pattern = name.replace(/[|\\{}()[\]^$+*?.]/g, (ch) =>
      ch === '*' ? '.*' : ch === '?' ? '.' : `\\${ch}`,
    );

    return {
      name: new RegExp(`^${pattern}$`),
      versions:
        versionIndex === -1
          ? undefined
          : entry
              .slice(versionIndex + 1)
              .split('||')
              .map((version) => valid(version.trim()))
              .filter((version) => version !== null),
    };
  });

  return (name, version) => {
    const normalizedVersion = valid(version) ?? version;

    return rules.some(
      (rule) =>
        rule.name.test(name) && (!rule.versions || rule.versions.includes(normalizedVersion)),
    );
  };
}

/**
 * Parses the output of the yarn npmMinimalAgeGate config command.
 * @param output The string output to parse (duration string or minutes).
 * @returns The duration in milliseconds.
 */
export function parseYarnReleaseAge(output: string, version: string): number {
  const value = output.trim();
  // If the setting is empty, or undefined/null string placeholder, no age limit is active.
  if (!value || value === 'undefined' || value === 'null') {
    // Starting with yarn version 4, the default value for minimum-release-age is 24 hours (1440 minutes).
    // In prior versions, it defaulted to 0.
    const major = parseInt(version.split('.')[0], 10);
    if (major >= 4) {
      return 1440 * 60000;
    }

    return 0;
  }

  // Parse Yarn duration format (e.g. "3d", "24h") or a raw minute value.
  const match = value.match(/^(\d+)(ms|s|m|h|d|w)?$/);
  if (!match) {
    return 0;
  }

  const amount = parseInt(match[1], 10);
  const unit = match[2];

  if (unit) {
    switch (unit) {
      case 'ms':
        return amount;
      case 's':
        return amount * 1000;
      case 'm':
        return amount * 60000;
      case 'h':
        return amount * 3600000;
      case 'd':
        return amount * 86400000;
      case 'w':
        return amount * 604800000;
    }
  }

  // Yarn unit-less config value is always minutes.
  return amount * 60000;
}

/**
 * Parses the output of the npm before config option.
 * Converts the absolute cutoff date into a relative age in milliseconds.
 * @param output The date string to parse.
 * @returns The age in milliseconds.
 */
export function parseNpmBeforeDate(output: string): number {
  const trimmed = output.trim();
  if (!trimmed || trimmed === 'null' || trimmed === 'undefined') {
    return 0;
  }

  const parsedDate = Date.parse(trimmed);
  if (isNaN(parsedDate)) {
    return 0;
  }

  const age = Date.now() - parsedDate;

  return age > 0 ? age : 0;
}

/**
 * Parses npm's configuration listing, preserving the precedence of configuration sources.
 * Within each source, an explicit before date takes precedence over min-release-age.
 * npm lists sources in ascending priority and comments out values overridden by later sources.
 * @param output The output of npm config list.
 * @returns The effective minimum release age in milliseconds.
 */
export function parseNpmReleaseAge(output: string): number {
  let age = 0;
  let before: string | null | undefined;
  let days: number | null | undefined;

  function applySource(): void {
    if (before !== undefined) {
      age = before === null ? 0 : parseNpmBeforeDate(before);
    } else if (days !== undefined && days !== null) {
      age = Math.max(0, days * 86400000);
    }

    before = undefined;
    days = undefined;
  }

  for (const line of output.split(/\r?\n/)) {
    if (/^; "(?:default|builtin|global|user|project|env|cli)" config from /.test(line)) {
      applySource();
      continue;
    }

    // Retain overridden values so that precedence between the two distinct keys is
    // determined within each original source, rather than across the flattened listing.
    const match = /^(?:; )?(before|min-release-age) = (.+?)(?: ; overridden by \w+)?$/.exec(line);
    if (!match) {
      continue;
    }

    try {
      const value: unknown = JSON.parse(match[2]);
      if (match[1] === 'before' && (typeof value === 'string' || value === null)) {
        before = value;
      } else if (
        match[1] === 'min-release-age' &&
        (value === null || (typeof value === 'number' && Number.isFinite(value * 86400000)))
      ) {
        days = value;
      }
    } catch {
      // Ignore invalid or unsupported configuration values.
    }
  }

  applySource();

  return age;
}
