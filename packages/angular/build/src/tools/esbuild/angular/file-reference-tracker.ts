/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { normalize } from 'node:path';

export class FileReferenceTracker {
  #referencingFiles = new Map<string, Set<string>>();

  /** References removed by the most recent update, keyed by the containing file. */
  #removedReferences = new Map<string, Set<string>>();

  get referencedFiles() {
    return this.#referencingFiles.keys();
  }

  add(containingFile: string, referencedFiles: Iterable<string>): void {
    const normalizedContainingFile = normalize(containingFile);
    for (const file of referencedFiles) {
      const normalizedReferencedFile = normalize(file);
      if (normalizedReferencedFile === normalizedContainingFile) {
        // Containing file is already known to the AOT compiler
        continue;
      }

      const referencing = this.#referencingFiles.get(normalizedReferencedFile);
      if (referencing === undefined) {
        this.#referencingFiles.set(normalizedReferencedFile, new Set([normalizedContainingFile]));
      } else {
        referencing.add(normalizedContainingFile);
      }
    }
  }

  /**
   * Restores the references of a containing file that were removed by the most recent update.
   * This keeps the references watched when the containing file could not be processed again.
   */
  restore(containingFile: string): void {
    const removed = this.#removedReferences.get(normalize(containingFile));
    if (removed) {
      this.add(containingFile, removed);
    }
  }

  /**
   *
   * @param changed The set of changed files.
   */
  update(changed: Set<string>): Set<string> {
    this.#removedReferences.clear();

    // Lazily initialized to avoid unneeded copying if there are no additions to return
    let allChangedFiles: Set<string> | undefined;

    // Add referencing files to fully notify the AOT compiler of required component updates
    for (const modifiedFile of changed) {
      const normalizedModifiedFile = normalize(modifiedFile);
      const referencing = this.#referencingFiles.get(normalizedModifiedFile);
      if (referencing) {
        allChangedFiles ??= new Set(changed);
        for (const referencingFile of referencing) {
          allChangedFiles.add(referencingFile);

          const removed = this.#removedReferences.get(referencingFile);
          if (removed) {
            removed.add(normalizedModifiedFile);
          } else {
            this.#removedReferences.set(referencingFile, new Set([normalizedModifiedFile]));
          }
        }
        // Cleanup the stale record which will be updated by new resource transforms
        this.#referencingFiles.delete(normalizedModifiedFile);
      }
    }

    return allChangedFiles ?? changed;
  }
}
