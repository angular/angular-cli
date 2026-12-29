/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { stat } from 'node:fs/promises';
import { normalize } from 'node:path';
import type { IdKind } from './transform-host';

// TODO: Replace with `FileUpdateType` and `FileInvalidation` from `@angular/compiler/analysis`
// once the package version containing that entry point is adopted.
export enum FileUpdateType {
  Created = 0,
  Deleted = 1,
  Changed = 2,
}

export interface FileInvalidation {
  filePath: string;
  updateType: FileUpdateType;
  idKind?: IdKind;
}

/**
 * Classifies flat sets of modified file paths into {@link FileInvalidation} events (`Created`,
 * `Deleted`, or `Changed`) for the Angular preprocessor's incremental analyzer.
 *
 * `AngularCompilation.update()` and `AngularHostOptions.modifiedFiles` report only paths without
 * event kinds and can overlap on the same rebuild. This tracker deduplicates queued and per-build
 * paths, probes file existence on disk, and maintains the set of known files so the analyzer
 * flushes module resolutions when files appear or disappear.
 */
export class FileInvalidationTracker {
  readonly #knownFiles = new Set<string>();
  readonly #pendingFiles = new Set<string>();

  /** Records file paths known to exist in the current compilation (e.g. `referencedFiles`). */
  track(files: Iterable<string>): void {
    for (const file of files) {
      this.#knownFiles.add(normalize(file));
    }
  }

  /** Queues modified file paths to be classified on the next {@link flush}. */
  queue(files: Iterable<string>): void {
    for (const file of files) {
      this.#pendingFiles.add(normalize(file));
    }
  }

  /**
   * Drains all queued paths together with any `additionalFiles` (deduplicating overlaps), probes
   * disk existence, updates the known-files set, and returns the resulting invalidation events.
   *
   * Missing paths are reported as `Deleted` even if they were not previously known, since a file can
   * be loaded by a build that fails before its files are tracked. Unknown paths that exist but are
   * not regular files (for example, directories) are omitted.
   *
   * The returned events are not repeated by later calls and must be applied to the analyzer
   * immediately. If applying them fails, call {@link clear} and discard the analyzer's state.
   */
  async flush(additionalFiles?: Iterable<string>): Promise<FileInvalidation[]> {
    const candidates = new Set<string>(this.#pendingFiles);
    this.#pendingFiles.clear();

    if (additionalFiles) {
      for (const file of additionalFiles) {
        candidates.add(normalize(file));
      }
    }

    if (candidates.size === 0) {
      return [];
    }

    const entries = [...candidates];
    const states = await Promise.all(entries.map((filePath) => getFileState(filePath)));

    const updates: FileInvalidation[] = [];
    for (let i = 0; i < entries.length; i++) {
      const filePath = entries[i];
      const state = states[i];
      const wasKnown = this.#knownFiles.has(filePath);

      if (state === 'file') {
        this.#knownFiles.add(filePath);
        updates.push({
          filePath,
          updateType: wasKnown ? FileUpdateType.Changed : FileUpdateType.Created,
        });
      } else if (wasKnown || state === 'missing') {
        this.#knownFiles.delete(filePath);
        updates.push({
          filePath,
          updateType: FileUpdateType.Deleted,
        });
      }
    }

    return updates;
  }

  /** Releases all tracked and queued file paths. */
  clear(): void {
    this.#knownFiles.clear();
    this.#pendingFiles.clear();
  }
}

async function getFileState(path: string): Promise<'file' | 'missing' | 'other'> {
  try {
    return (await stat(path)).isFile() ? 'file' : 'other';
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return 'missing';
    }

    // Treat unreadable paths as existing files so the analyzer host surfaces the I/O error
    // instead of reporting the file as deleted.
    return 'file';
  }
}
