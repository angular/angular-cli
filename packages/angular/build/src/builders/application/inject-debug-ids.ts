/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { BuildOutputFile, BuildOutputFileType } from '../../tools/esbuild/bundler-files';
import {
  extractDebugIdFromJs,
  generateDebugId,
  injectDebugIdIntoJs,
  injectDebugIdIntoSourceMap,
} from '../../utils/debug-id';

/**
 * Embeds an ECMA-426 Debug ID into every browser JavaScript output that has a
 * matching source map sibling.
 *
 * The Debug ID is derived deterministically (UUIDv5) from the JavaScript content
 * (before the comment is added), which is also what the hashed output file name
 * covers. Deriving it from the output source map instead would let a change that
 * only affects the map (for example a different minifier mapping) alter the JS
 * bytes and its integrity hash while the hashed file name stays the same.
 * Rebuilds of the same source therefore produce the same ID. The JS file gets a
 * `//# debugId=<uuid>` comment placed above any existing
 * `//# sourceMappingURL=` line and the source map JSON gets a top-level
 * `"debugId"` field. Together they make build artifacts self-identifying as
 * proposed by https://github.com/tc39/ecma426/blob/main/proposals/debug-id.md.
 */
export function injectDebugIds(outputFiles: BuildOutputFile[]): void {
  const filesByPath = new Map<string, BuildOutputFile>();
  for (const file of outputFiles) {
    filesByPath.set(file.path, file);
  }

  const encoder = new TextEncoder();

  for (const file of outputFiles) {
    if (file.type !== BuildOutputFileType.Browser || !file.path.endsWith('.js')) {
      continue;
    }

    const map = filesByPath.get(`${file.path}.map`);
    if (!map) {
      continue;
    }

    const mapText = map.text;
    // Reuse an existing Debug ID so repeated injection stays idempotent (the
    // i18n path runs the post-bundle step once per locale over shared outputs).
    const id = extractDebugIdFromJs(file.text) ?? generateDebugId(file.text);
    file.contents = encoder.encode(injectDebugIdIntoJs(file.text, id));
    map.contents = encoder.encode(injectDebugIdIntoSourceMap(mapText, id));
  }
}
