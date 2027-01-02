/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  BuildOutputFile,
  BuildOutputFileType,
  createOutputFile,
} from '../../tools/esbuild/bundler-files';
import { injectDebugIds } from './inject-debug-ids';

const DEBUG_ID_COMMENT = /\/\/# debugId=([0-9a-f-]{36})/;
const JS_CONTENT = 'console.log("main");\n//# sourceMappingURL=main.js.map\n';

function createBrowserFile(path: string, content: string): BuildOutputFile {
  return createOutputFile(path, content, BuildOutputFileType.Browser);
}

function createMap(content: string): BuildOutputFile {
  return createBrowserFile('main.js.map', content);
}

function readDebugId(file: BuildOutputFile): string | undefined {
  return DEBUG_ID_COMMENT.exec(file.text)?.[1];
}

function readMapDebugId(file: BuildOutputFile): unknown {
  return (JSON.parse(file.text) as Record<string, unknown>)['debugId'];
}

describe('injectDebugIds', () => {
  it('derives the debug ID from the JavaScript content rather than the source map', () => {
    const firstJs = createBrowserFile('main.js', JS_CONTENT);
    const firstMap = createMap(JSON.stringify({ version: 3, mappings: 'AAAA' }));
    injectDebugIds([firstJs, firstMap]);

    // Same JavaScript content, but a different output source map (e.g. a minifier
    // mapping the same output differently).
    const secondJs = createBrowserFile('main.js', JS_CONTENT);
    const secondMap = createMap(
      JSON.stringify({ version: 3, names: ['main'], mappings: 'BBBB' }),
    );
    injectDebugIds([secondJs, secondMap]);

    const firstId = readDebugId(firstJs);
    expect(firstId).toMatch(/^[0-9a-f-]{36}$/);
    expect(readDebugId(secondJs)).toBe(firstId);
    expect(secondJs.text).toBe(firstJs.text);
    expect(readMapDebugId(firstMap)).toBe(firstId);
    expect(readMapDebugId(secondMap)).toBe(firstId);
  });

  it('changes the debug ID when the JavaScript content changes', () => {
    const firstJs = createBrowserFile('main.js', JS_CONTENT);
    const firstMap = createMap(JSON.stringify({ version: 3, mappings: 'AAAA' }));
    injectDebugIds([firstJs, firstMap]);

    const secondJs = createBrowserFile(
      'main.js',
      'console.log("changed");\n//# sourceMappingURL=main.js.map\n',
    );
    const secondMap = createMap(JSON.stringify({ version: 3, mappings: 'AAAA' }));
    injectDebugIds([secondJs, secondMap]);

    expect(readDebugId(firstJs)).toBeDefined();
    expect(readDebugId(secondJs)).toBeDefined();
    expect(readDebugId(secondJs)).not.toBe(readDebugId(firstJs));
    expect(readMapDebugId(firstMap)).toBe(readDebugId(firstJs));
    expect(readMapDebugId(secondMap)).toBe(readDebugId(secondJs));
  });

  it('is idempotent when run again over the same files', () => {
    const js = createBrowserFile('main.js', JS_CONTENT);
    const map = createMap(JSON.stringify({ version: 3, mappings: 'AAAA' }));

    injectDebugIds([js, map]);
    const jsAfterFirstRun = js.text;
    const mapAfterFirstRun = map.text;

    injectDebugIds([js, map]);
    expect(js.text).toBe(jsAfterFirstRun);
    expect(map.text).toBe(mapAfterFirstRun);
  });

  it('skips JavaScript files without a source map sibling', () => {
    const js = createBrowserFile('main.js', JS_CONTENT);
    injectDebugIds([js]);
    expect(js.text).toBe(JS_CONTENT);
  });

  it('skips non-browser output files', () => {
    const js = createOutputFile(
      'server.mjs',
      'console.log("server");\n//# sourceMappingURL=server.mjs.map\n',
      BuildOutputFileType.ServerApplication,
    );
    const map = createOutputFile(
      'server.mjs.map',
      JSON.stringify({ version: 3, mappings: 'AAAA' }),
      BuildOutputFileType.ServerApplication,
    );
    const jsBefore = js.text;
    const mapBefore = map.text;

    injectDebugIds([js, map]);
    expect(js.text).toBe(jsBefore);
    expect(map.text).toBe(mapBefore);
  });
});
