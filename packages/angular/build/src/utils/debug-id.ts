/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { createHash } from 'node:crypto';

/**
 * Fixed RFC 4122 namespace UUID used to derive deterministic UUIDv5 build/Debug IDs.
 * Treated as 16 raw bytes when fed into the SHA-1 of `namespace || name`.
 *
 * The exact value is arbitrary but must remain stable across releases so that
 * the same source map content always yields the same Debug ID.
 */
const ANGULAR_BUILD_NAMESPACE = Buffer.from('6f9619ff8b86d011b42d00cf4fc964ff', 'hex');

/**
 * Generates a deterministic UUIDv5 (RFC 4122 §4.3) Debug ID from the given name bytes.
 *
 * Determinism is recommended by the ECMA-426 "Source Map Debug ID" proposal
 * (https://github.com/tc39/ecma426/blob/main/proposals/debug-id.md) so that the
 * produced artifacts are stable across builds with the same source content.
 *
 * @param name Bytes that uniquely identify the artifact (typically the source map content).
 * @returns A canonical UUIDv5 string (lowercase, hyphenated).
 */
export function generateDebugId(name: string | Uint8Array): string {
  const sha = createHash('sha1').update(ANGULAR_BUILD_NAMESPACE).update(name).digest();

  // Set version (5) in the high nibble of byte 6.
  sha[6] = (sha[6] & 0x0f) | 0x50;
  // Set RFC 4122 variant bits (10xx) in byte 8.
  sha[8] = (sha[8] & 0x3f) | 0x80;

  const h = sha.toString('hex');

  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** Pattern matching an existing `//# debugId=<uuid>` comment at the end of the file. */
const DEBUG_ID_COMMENT = /(\n\/\/# debugId=[^\r\n]*)(\n\/\/# sourceMappingURL=[^\r\n]*)?(\s*)$/;

/**
 * Inserts (or replaces) a `//# debugId=<id>` comment in the given JavaScript code.
 *
 * Per ECMA-426, the comment must appear within the last 5 lines and SHOULD be
 * placed immediately above any `//# sourceMappingURL=` comment so that existing
 * tools that only consult the final line still find the source-map URL.
 *
 * The code is handled as bytes since output files can be several megabytes large
 * and only their last lines are relevant here.
 */
export function injectDebugIdIntoJs(code: Uint8Array, id: string): Uint8Array {
  const buffer = toBuffer(code);
  const comment = `//# debugId=${id}`;

  // Replace any existing debugId comment to keep the operation idempotent.
  if (buffer.includes('\n//# debugId=')) {
    const text = buffer.toString('utf-8');
    if (DEBUG_ID_COMMENT.test(text)) {
      return Buffer.from(
        text.replace(DEBUG_ID_COMMENT, (_, p1, p2, p3) => `\n${comment}${p2 || ''}${p3 || ''}`),
      );
    }
  }

  // Insert above the source map reference if it is the last line of the file.
  const sourceMappingUrl = buffer.lastIndexOf('\n//# sourceMappingURL=');
  if (
    sourceMappingUrl !== -1 &&
    /^[^\r\n]*\s*$/.test(buffer.toString('utf-8', sourceMappingUrl + 1))
  ) {
    return Buffer.concat([
      buffer.subarray(0, sourceMappingUrl),
      Buffer.from(`\n${comment}`),
      buffer.subarray(sourceMappingUrl),
    ]);
  }

  // No source map reference; append at the very end on its own line.
  const separator = buffer[buffer.length - 1] === 0x0a ? '' : '\n';

  return Buffer.concat([buffer, Buffer.from(`${separator}${comment}\n`)]);
}

/**
 * Sets the top-level `debugId` field on a JSON source map.
 *
 * Per ECMA-426, source maps embed the same Debug ID under a `debugId` key so
 * that consumers can pair a generated file with its source map without relying
 * on URL/path conventions.
 *
 * The field is appended without parsing the source map, which avoids parsing and
 * serializing the content of every source file a second time.
 */
export function injectDebugIdIntoSourceMap(map: Uint8Array, id: string): Uint8Array {
  const buffer = toBuffer(map);
  const end = buffer.lastIndexOf('}');
  // A source map that is not a JSON object is malformed; do not corrupt it further.
  if (end === -1 || buffer.toString('utf-8', end + 1).trim() !== '') {
    return map;
  }

  // An unescaped `"debugId"` can only be a property name, so an existing field must be replaced.
  if (buffer.includes('"debugId"')) {
    return replaceDebugId(buffer, id) ?? map;
  }

  let last = end - 1;
  while (last >= 0 && isJsonWhitespace(buffer[last])) {
    last--;
  }

  // Preserve existing pretty-print indentation when the source map is formatted.
  const indent = buffer.toString('utf-8', 0, 64).match(/^[^{]*{\r?\n([ \t]+)/)?.[1];
  const separator = buffer[last] === 0x7b /* { */ ? '' : ',';
  const field = indent
    ? `${separator}\n${indent}"debugId": "${id}"`
    : `${separator}"debugId":"${id}"`;

  return Buffer.concat([
    buffer.subarray(0, last + 1),
    Buffer.from(field),
    buffer.subarray(last + 1),
  ]);
}

/**
 * Strips any existing `debugId` field from the source map JSON to restore
 * the original JSON contents for deterministic/idempotent hashing.
 */
export function stripDebugIdFromSourceMap(map: Uint8Array): Uint8Array {
  const buffer = toBuffer(map);
  if (!buffer.includes('"debugId"')) {
    return map;
  }

  return Buffer.from(
    buffer
      .toString('utf-8')
      .replace(/,\s*"debugId"\s*:\s*"[^"]*"|\s*"debugId"\s*:\s*"[^"]*"\s*,?/g, ''),
  );
}

function replaceDebugId(map: Buffer, id: string): Uint8Array | undefined {
  const json = map.toString('utf-8');
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return undefined;
  }

  if (parsed['debugId'] === id) {
    return undefined;
  }

  parsed['debugId'] = id;
  const indent = json.match(/^[^{]*{\r?\n([ \t]+)/)?.[1];

  return Buffer.from(JSON.stringify(parsed, null, indent));
}

function isJsonWhitespace(byte: number): boolean {
  return byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;
}

function toBuffer(data: Uint8Array): Buffer {
  return Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}
