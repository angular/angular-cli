/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type { OnLoadResult, PluginBuild } from 'esbuild';
import { normalize, sep } from 'node:path';

export interface LoadResultCache {
  get(path: string): OnLoadResult | Promise<OnLoadResult | undefined> | undefined;
  put(path: string, result: OnLoadResult): Promise<void>;
  invalidate(path: string): boolean;
  readonly watchFiles: ReadonlyArray<string>;
  readonly watchDirs?: ReadonlyArray<string>;
}

export function createCachedLoad(
  cache: LoadResultCache | undefined,
  callback: Parameters<PluginBuild['onLoad']>[1],
): Parameters<PluginBuild['onLoad']>[1] {
  if (cache === undefined) {
    return callback;
  }

  return async (args) => {
    const loadCacheKey = `${args.namespace}:${args.path}`;
    let result: OnLoadResult | null | undefined = await cache.get(loadCacheKey);

    if (result === undefined) {
      result = await callback(args);

      // Do not cache null or undefined
      if (result) {
        // Ensure requested path is included if it was a resolved file
        if (args.namespace === 'file') {
          result.watchFiles ??= [];
          if (!result.watchFiles.includes(args.path)) {
            result.watchFiles.push(args.path);
          }
        }
        await cache.put(loadCacheKey, result);
      }
    }

    return result;
  };
}

export class MemoryLoadResultCache implements LoadResultCache {
  #loadResults = new Map<string, OnLoadResult>();
  #fileDependencies = new Map<string, Set<string>>();
  #watchFilesPerKey = new Map<string, ReadonlyArray<string>>();
  #directoryDependencies = new Map<string, Set<string>>();
  #watchDirsPerKey = new Map<string, ReadonlyArray<string>>();

  get(path: string): OnLoadResult | undefined {
    return this.#loadResults.get(path);
  }

  async put(path: string, result: OnLoadResult): Promise<void> {
    const previousWatchFiles = this.#watchFilesPerKey.get(path);

    if (result.errors && result.errors.length > 0) {
      if (previousWatchFiles) {
        result.watchFiles = Array.from(
          new Set([...(result.watchFiles ?? []), ...previousWatchFiles]),
        );
      }
      const previousWatchDirs = this.#watchDirsPerKey.get(path);
      if (previousWatchDirs) {
        result.watchDirs = Array.from(new Set([...(result.watchDirs ?? []), ...previousWatchDirs]));
      }
    }

    this.#updateDirectoryDependencies(path, result.watchDirs);

    const currentNormalizedWatchFiles = new Set(result.watchFiles?.map(normalize) ?? []);

    // Clean up any previous file dependencies that are no longer referenced
    if (previousWatchFiles) {
      for (const watchFile of previousWatchFiles) {
        const normalizedWatchFile = normalize(watchFile);
        if (!currentNormalizedWatchFiles.has(normalizedWatchFile)) {
          const affected = this.#fileDependencies.get(normalizedWatchFile);
          if (affected) {
            affected.delete(path);
            if (affected.size === 0) {
              this.#fileDependencies.delete(normalizedWatchFile);
            }
          }
        }
      }
    }

    if (result.watchFiles && result.watchFiles.length > 0) {
      this.#watchFilesPerKey.set(path, [...result.watchFiles]);
    } else {
      this.#watchFilesPerKey.delete(path);
    }

    this.#loadResults.set(path, result);
    if (result.watchFiles) {
      for (const watchFile of result.watchFiles) {
        // Normalize the watch file path to ensure OS consistent paths
        const normalizedWatchFile = normalize(watchFile);
        let affected = this.#fileDependencies.get(normalizedWatchFile);
        if (affected === undefined) {
          affected = new Set();
          this.#fileDependencies.set(normalizedWatchFile, affected);
        }
        affected.add(path);
      }
    }
  }

  #updateDirectoryDependencies(path: string, watchDirs: ReadonlyArray<string> | undefined): void {
    const currentDirs = new Set(watchDirs?.map(normalize) ?? []);

    // Clean up any previous directory dependencies that are no longer referenced
    for (const dir of this.#watchDirsPerKey.get(path) ?? []) {
      if (!currentDirs.has(dir)) {
        const affected = this.#directoryDependencies.get(dir);
        affected?.delete(path);
        if (affected?.size === 0) {
          this.#directoryDependencies.delete(dir);
        }
      }
    }

    if (currentDirs.size === 0) {
      this.#watchDirsPerKey.delete(path);

      return;
    }

    this.#watchDirsPerKey.set(path, [...currentDirs]);
    for (const dir of currentDirs) {
      let affected = this.#directoryDependencies.get(dir);
      if (affected === undefined) {
        affected = new Set();
        this.#directoryDependencies.set(dir, affected);
      }
      affected.add(path);
    }
  }

  invalidate(path: string): boolean {
    let invalidated = false;

    const affectedPaths = this.#fileDependencies.get(path);
    if (affectedPaths) {
      for (const affected of affectedPaths) {
        this.#loadResults.delete(affected);
      }
      invalidated = true;
    }

    // Results that declared a directory in `watchDirs` depend on its contents, so a file
    // added to (or removed from) the directory must regenerate them. The loop only runs
    // over directory dependencies, so caches without any stay a single map lookup.
    for (const [dir, affected] of this.#directoryDependencies) {
      if (path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep)) {
        for (const key of affected) {
          this.#loadResults.delete(key);
        }
        invalidated = true;
      }
    }

    return invalidated;
  }

  get watchFiles(): string[] {
    // this.#loadResults.keys() is not included here because the keys
    // are namespaced request paths and not disk-based file paths.
    return [...this.#fileDependencies.keys()];
  }

  get watchDirs(): string[] {
    return [...this.#directoryDependencies.keys()];
  }

  clear(): void {
    this.#loadResults.clear();
    this.#fileDependencies.clear();
    this.#watchFilesPerKey.clear();
    this.#directoryDependencies.clear();
    this.#watchDirsPerKey.clear();
  }
}
