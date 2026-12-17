/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { parseSync } from 'oxc-parser';
import ts from 'typescript';
import { type AngularTransformOptions, transformAngularCode } from './transform';

describe('webWorkerTransformer', () => {
  const defaultFilename = '/project/src/app.ts';

  const transformSource = (
    sourceCode: string,
    options?: Partial<AngularTransformOptions> & {
      filename?: string;
    },
  ): Promise<string> => {
    const {
      filename = defaultFilename,
      processWebWorker = (file: string) => (file === './app.worker' ? 'worker-ABCD1234.js' : file),
      ...transformOptions
    } = options ?? {};

    return transformAngularCode(filename, sourceCode, {
      processWebWorker,
      ...transformOptions,
    });
  };

  const extractInlineSourceMap = (
    code: string,
  ): { version: number; sources: string[]; sourcesContent?: string[]; mappings: string } => {
    const matches = [
      ...code.matchAll(/\/\/# sourceMappingURL=data:application\/json;charset=utf-8;base64,(\S+)/g),
    ];
    expect(matches.length).toBe(1);

    return JSON.parse(Buffer.from(matches[0][1], 'base64').toString('utf-8')) as {
      version: number;
      sources: string[];
      sourcesContent?: string[];
      mappings: string;
    };
  };

  it('rewrites Worker URL and appends default module options when omitted', async () => {
    const source = `const worker = new Worker(new URL('./app.worker', import.meta.url));`;
    const result = await transformSource(source);

    expect(result).toBe(
      `const worker = new Worker(new URL("worker-ABCD1234.js", import.meta.url), { type: "module" });`,
    );
    expect(parseSync(defaultFilename, result).errors).toEqual([]);
  });

  it('rewrites SharedWorker URL and appends default module options when omitted', async () => {
    const source = `const worker = new SharedWorker(new URL('./app.worker', import.meta.url));`;
    const result = await transformSource(source);

    expect(result).toBe(
      `const worker = new SharedWorker(new URL("worker-ABCD1234.js", import.meta.url), { type: "module" });`,
    );
    expect(parseSync(defaultFilename, result).errors).toEqual([]);
  });

  it('preserves existing second options argument', async () => {
    const source = `const worker = new Worker(new URL('./app.worker', import.meta.url), { type: 'module', name: 'bg' });`;
    const result = await transformSource(source);

    expect(result).toBe(
      `const worker = new Worker(new URL("worker-ABCD1234.js", import.meta.url), { type: 'module', name: 'bg' });`,
    );
    expect(parseSync(defaultFilename, result).errors).toEqual([]);
  });

  it('produces valid syntax with trailing commas and end-of-line comments on 1-arg calls', async () => {
    const source = [
      'const a = new Worker(',
      "  new URL('./app.worker', import.meta.url), // trailing comma + comment",
      ');',
      'const b = new Worker(',
      "  new URL('./app.worker', import.meta.url) // comment without trailing comma",
      ');',
    ].join('\n');

    const result = await transformSource(source);
    expect(result).toContain('new URL("worker-ABCD1234.js", import.meta.url), { type: "module" }');
    expect(result).toContain('// trailing comma + comment');
    expect(result).toContain('// comment without trailing comma');
    expect(parseSync(defaultFilename, result).errors).toEqual([]);
  });

  it('passes file path and importer to fileProcessor and leaves source unchanged when path is unchanged', async () => {
    const processor = jasmine.createSpy('processWebWorker').and.callFake((file: string) => file);
    const source = `const worker = new Worker(new URL('./unchanged.worker', import.meta.url));`;

    expect(await transformSource(source, { processWebWorker: processor })).toBe(source);
    expect(processor).toHaveBeenCalledWith('./unchanged.worker', defaultFilename);
  });

  it('returns source unchanged when Worker appears without import.meta', async () => {
    const source = `const label = 'Worker'; const w = new Worker('./app.worker');`;

    expect(await transformSource(source)).toBe(source);
  });

  it('ignores unsupported Worker and URL call shapes', async () => {
    const cases = [
      `new Worker();`,
      `new Worker(new URL('./app.worker', import.meta.url), {}, extra);`,
      `new Worker(...args);`,
      `new Worker(new URL(...urlArgs));`,
      `new Worker(new URL('./app.worker'));`,
      `new Worker(new URL('./app.worker', import.meta.url, extra));`,
      `new Worker(new OtherURL('./app.worker', import.meta.url));`,
      `new Worker(new URL(dynamicPath, import.meta.url));`,
      `new Worker(new URL('./app.worker', import.meta.href));`,
      `new Worker(new URL('./app.worker', import.meta?.url));`,
      `function f() { return new Worker(new URL('./app.worker', new.target.url)); }`,
      `new Worker(new URL('./app.worker', other.url));`,
    ];

    for (const source of cases) {
      expect(await transformSource(source))
        .withContext(source)
        .toBe(source);
    }
  });

  it('supports no-substitution template literals and escapes special characters in replacement paths', async () => {
    const source = 'const worker = new Worker(new URL(`./app.worker`, import.meta.url));';
    const result = await transformSource(source, {
      processWebWorker: () => 'worker-"quoted".js',
    });

    expect(result).toBe(
      `const worker = new Worker(new URL("worker-\\"quoted\\".js", import.meta.url), { type: "module" });`,
    );
    expect(parseSync(defaultFilename, result).errors).toEqual([]);
  });

  it('emits an inline sourcemap with sourcesContent when no input map exists', async () => {
    const source = `export const worker = new Worker(new URL('./app.worker', import.meta.url));\n`;
    const result = await transformSource(source, { sourcemap: true });

    const map = extractInlineSourceMap(result);
    expect(map.version).toBe(3);
    expect(map.sources).toEqual(['app.ts']);
    expect(map.sourcesContent).toEqual([source]);
    expect(map.mappings.length).toBeGreaterThan(0);
  });

  it('remaps an existing inline sourcemap from transpiled JavaScript', async () => {
    const originalTs = [
      'interface Config { name: string; }',
      `export const worker = new Worker(new URL('./app.worker', import.meta.url));`,
      '',
    ].join('\n');

    const transpiled = ts.transpileModule(originalTs, {
      fileName: defaultFilename,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ES2022,
        inlineSourceMap: true,
        inlineSources: true,
      },
    });

    const result = await transformSource(transpiled.outputText, {
      isJavaScript: true,
      sourcemap: true,
    });

    expect(result).toContain('new URL("worker-ABCD1234.js", import.meta.url), { type: "module" }');
    expect(parseSync(defaultFilename, result, { lang: 'js' }).errors).toEqual([]);

    const map = extractInlineSourceMap(result);
    expect(map.version).toBe(3);
    expect(map.sources).toEqual(['app.ts']);
    expect(map.sourcesContent).toEqual([originalTs]);
    expect(map.mappings.length).toBeGreaterThan(0);
  });

  it('applies both lazyRoutes and processWebWorker in a single pass', async () => {
    const source = [
      `export const worker = new Worker(new URL('./app.worker', import.meta.url));`,
      `export const routes = [{ path: 'home', loadComponent: () => import('./home') }];`,
    ].join('\n');

    const result = await transformSource(source, {
      lazyRoutes: {
        basePath: '/project/',
        resolveModule: (specifier) => (specifier === './home' ? '/project/src/home.ts' : undefined),
      },
    });

    expect(result).toContain('new URL("worker-ABCD1234.js", import.meta.url), { type: "module" }');
    expect(result).toContain('ɵentryName: "src/home.ts"');
    expect(parseSync(defaultFilename, result).errors).toEqual([]);
  });

  it('supports asynchronous processWebWorker callbacks', async () => {
    const source = `const worker = new Worker(new URL('./app.worker', import.meta.url));`;
    const result = await transformSource(source, {
      processWebWorker: async (file) => (file === './app.worker' ? 'worker-ASYNC123.js' : file),
    });

    expect(result).toBe(
      `const worker = new Worker(new URL("worker-ASYNC123.js", import.meta.url), { type: "module" });`,
    );
    expect(parseSync(defaultFilename, result).errors).toEqual([]);
  });
});
