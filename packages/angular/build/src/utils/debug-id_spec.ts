/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  generateDebugId,
  injectDebugIdIntoJs,
  injectDebugIdIntoSourceMap,
  stripDebugIdFromSourceMap,
} from './debug-id';

function injectIntoJs(text: string, id: string): string {
  return Buffer.from(injectDebugIdIntoJs(Buffer.from(text), id)).toString();
}

function injectIntoSourceMap(map: string, id: string): string {
  return Buffer.from(injectDebugIdIntoSourceMap(Buffer.from(map), id)).toString();
}

function stripFromSourceMap(map: string): string {
  return Buffer.from(stripDebugIdFromSourceMap(Buffer.from(map))).toString();
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('debug-id', () => {
  describe('generateDebugId', () => {
    it('produces a canonical UUIDv5 string', () => {
      expect(generateDebugId('hello')).toMatch(UUID);
      expect(generateDebugId(new TextEncoder().encode('hello'))).toMatch(UUID);
    });

    it('is deterministic for identical inputs', () => {
      expect(generateDebugId('same content')).toBe(generateDebugId('same content'));
    });

    it('differs for different inputs', () => {
      expect(generateDebugId('one')).not.toBe(generateDebugId('two'));
    });
  });

  describe('injectDebugIdIntoJs', () => {
    const id = '11111111-2222-5333-9444-555555555555';

    it('inserts the debugId comment immediately above sourceMappingURL', () => {
      const text = 'console.log(1);\n//# sourceMappingURL=foo.js.map\n';
      const result = injectIntoJs(text, id);
      expect(result).toBe(
        'console.log(1);\n//# debugId=11111111-2222-5333-9444-555555555555\n//# sourceMappingURL=foo.js.map\n',
      );
    });

    it('appends the comment when no sourceMappingURL is present', () => {
      const text = 'console.log(1);\n';
      const result = injectIntoJs(text, id);
      expect(result).toBe('console.log(1);\n//# debugId=11111111-2222-5333-9444-555555555555\n');
    });

    it('appends a leading newline when input does not end with one', () => {
      const text = 'console.log(1);';
      const result = injectIntoJs(text, id);
      expect(result).toBe('console.log(1);\n//# debugId=11111111-2222-5333-9444-555555555555\n');
    });

    it('replaces an existing debugId comment (idempotent)', () => {
      const original =
        'console.log(1);\n//# debugId=00000000-0000-5000-8000-000000000000\n//# sourceMappingURL=foo.js.map\n';
      const result = injectIntoJs(original, id);
      expect(result).toBe(
        'console.log(1);\n//# debugId=11111111-2222-5333-9444-555555555555\n//# sourceMappingURL=foo.js.map\n',
      );
      // Re-running with the same id is a no-op.
      expect(injectIntoJs(result, id)).toBe(result);
    });

    it('does not replace a debugId comment that is inside a string or template literal', () => {
      const text =
        'const t = `\n//# debugId=00000000-0000-5000-8000-000000000000\n`;\n//# sourceMappingURL=foo.js.map\n';
      const result = injectIntoJs(text, id);
      expect(result).toBe(
        'const t = `\n//# debugId=00000000-0000-5000-8000-000000000000\n`;\n' +
          `//# debugId=${id}\n` +
          '//# sourceMappingURL=foo.js.map\n',
      );
    });
  });

  describe('injectDebugIdIntoSourceMap', () => {
    const id = '11111111-2222-5333-9444-555555555555';

    it('adds a top-level debugId field', () => {
      const map = JSON.stringify({ version: 3, sources: ['a.ts'], mappings: '' });
      const updated = JSON.parse(injectIntoSourceMap(map, id));
      expect(updated.debugId).toBe(id);
      expect(updated.version).toBe(3);
    });

    it('overwrites an existing debugId field', () => {
      const map = JSON.stringify({ version: 3, debugId: 'old', mappings: '' });
      const updated = JSON.parse(injectIntoSourceMap(map, id));
      expect(updated.debugId).toBe(id);
    });

    it('returns the original input when debugId already matches', () => {
      const map =
        '{\n  "version": 3,\n  "debugId": "11111111-2222-5333-9444-555555555555",\n  "mappings": ""\n}';
      expect(injectIntoSourceMap(map, id)).toBe(map);
    });

    it('preserves indentation when updating a pretty-printed source map', () => {
      const map = '{\n\t"version": 3,\n\t"mappings": ""\n}';
      expect(injectIntoSourceMap(map, id)).toBe(
        '{\n\t"version": 3,\n\t"mappings": "",\n\t"debugId": "11111111-2222-5333-9444-555555555555"\n}',
      );
    });

    it('returns the original input when JSON is malformed', () => {
      const malformed = '{ this is not json';
      expect(injectIntoSourceMap(malformed, id)).toBe(malformed);
    });
  });

  describe('injectDebugIdIntoSourceMap with a formatted map', () => {
    const id = '11111111-2222-5333-9444-555555555555';

    it('keeps the existing formatting and can be stripped back to the original', () => {
      const map = '{\n  "version": 3,\n  "sources": ["a.ts"],\n  "mappings": ""\n}\n';
      const updated = injectIntoSourceMap(map, id);

      expect(updated).toBe(
        `{\n  "version": 3,\n  "sources": ["a.ts"],\n  "mappings": "",\n  "debugId": "${id}"\n}\n`,
      );
      expect(stripFromSourceMap(updated)).toBe(map);
    });
  });

  describe('stripDebugIdFromSourceMap', () => {
    it('removes the debugId field from pretty-printed source maps', () => {
      const original = '{\n\t"version": 3,\n\t"mappings": ""\n}';
      const updated =
        '{\n\t"version": 3,\n\t"mappings": "",\n\t"debugId": "11111111-2222-5333-9444-555555555555"\n}';
      expect(stripFromSourceMap(updated)).toBe(original);
    });

    it('removes the debugId field from minified source maps', () => {
      const original = '{"version":3,"mappings":""}';
      const updated =
        '{"version":3,"mappings":"","debugId":"11111111-2222-5333-9444-555555555555"}';
      expect(stripFromSourceMap(updated)).toBe(original);
    });

    it('removes the debugId field when it is the first property', () => {
      const original = '{\n\t"version": 3,\n\t"mappings": ""\n}';
      const updated =
        '{\n\t"debugId": "11111111-2222-5333-9444-555555555555",\n\t"version": 3,\n\t"mappings": ""\n}';
      expect(stripFromSourceMap(updated)).toBe(original);
    });
  });
});
