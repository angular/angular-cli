/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import assert from 'node:assert';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AngularHostOptions } from './angular-host';
import { DeclarationResolver } from './declaration-resolver';
import { TransformAnalyzerHost, type TransformAnalyzerHostOptions } from './transform-host';

type ResolveFn = NonNullable<AngularHostOptions['resolve']>;

function createHostOptions(
  resolve: ResolveFn,
  fileReplacements?: Record<string, string>,
): TransformAnalyzerHostOptions {
  return { resolve, fileReplacements };
}

describe('TransformAnalyzerHost', () => {
  let root: string;
  let importer: string;

  beforeEach(async () => {
    const baseTmpDir = process.env['TEST_TMPDIR'];
    assert(baseTmpDir, 'TEST_TMPDIR is not set');
    root = await realpath(await mkdtemp(join(baseTmpDir, 'angular-cli-transform-host-')));
    importer = join(root, 'src', 'app', 'app.ts');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function writeFiles(files: Record<string, string | object>): Promise<void> {
    for (const [file, content] of Object.entries(files)) {
      const path = join(root, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, typeof content === 'string' ? content : JSON.stringify(content));
    }
  }

  it('throws when hostOptions does not provide a resolve callback', () => {
    expect(() => new TransformAnalyzerHost({})).toThrowError(/resolve callback/);
  });

  describe('resolve', () => {
    it('maps analyzer import kinds to bundler resolve kinds', async () => {
      const target = join(root, 'src', 'app', 'child.ts');
      const resolveSpy = jasmine
        .createSpy<ResolveFn>('resolve')
        .and.resolveTo({ path: target, external: false });
      const host = new TransformAnalyzerHost(createHostOptions(resolveSpy));

      const results = await host.resolve([
        { importer, specifier: './a', kind: 'import', typeOnly: false },
        { importer, specifier: './b', kind: 're-export', typeOnly: false },
        { importer, specifier: './c', kind: 'type-import', typeOnly: true },
        { importer, specifier: './d', kind: 'dynamic-import', typeOnly: false },
      ]);

      expect(resolveSpy.calls.allArgs()).toEqual([
        ['./a', importer, 'import-statement'],
        ['./b', importer, 'import-statement'],
        ['./c', importer, 'import-statement'],
        ['./d', importer, 'dynamic-import'],
      ]);
      expect(results).toEqual([
        { id: target, idKind: 'path', external: false },
        { id: target, idKind: 'path', external: false },
        { id: target, idKind: 'path', external: false },
        { id: target, idKind: 'path', external: false },
      ]);
    });

    it('applies fileReplacements after the bundler resolves a file', async () => {
      const original = join(root, 'src', 'env.ts');
      const replacement = join(root, 'src', 'env.prod.ts');
      const resolveSpy = jasmine
        .createSpy<ResolveFn>('resolve')
        .and.resolveTo({ path: original, external: false });
      const host = new TransformAnalyzerHost(
        createHostOptions(resolveSpy, { [original]: replacement }),
      );

      expect(
        await host.resolve([{ importer, specifier: '../env', kind: 'import', typeOnly: false }]),
      ).toEqual([{ id: replacement, idKind: 'path', external: false }]);
    });

    it('applies fileReplacements only once', async () => {
      const first = join(root, 'src', 'first.ts');
      const second = join(root, 'src', 'second.ts');
      const host = new TransformAnalyzerHost(
        createHostOptions(async () => ({ path: first, external: false }), {
          [first]: second,
          [second]: first,
        }),
      );

      expect(
        await host.resolve([{ importer, specifier: '../first', kind: 'import', typeOnly: false }]),
      ).toEqual([{ id: second, idKind: 'path', external: false }]);
    });

    it('resolves external modules to declaration files via DeclarationResolver', async () => {
      await writeFiles({
        'node_modules/@scope/lib/package.json': {
          exports: { '.': { types: './types/lib.d.ts', default: './fesm2022/lib.mjs' } },
        },
        'node_modules/@scope/lib/types/lib.d.ts': '',
      });
      const resolveSpy = jasmine
        .createSpy<ResolveFn>('resolve')
        .and.callFake(async (specifier) => ({ path: specifier, external: true }));
      const host = new TransformAnalyzerHost(createHostOptions(resolveSpy));

      expect(
        await host.resolve([
          { importer, specifier: '@scope/lib', kind: 'import', typeOnly: false },
          { importer, specifier: 'untyped-pkg', kind: 'import', typeOnly: false },
        ]),
      ).toEqual([
        {
          id: join(root, 'node_modules', '@scope', 'lib', 'types', 'lib.d.ts'),
          idKind: 'path',
          format: 'dts',
          external: true,
        },
        null,
      ]);
    });

    it('resolves bundled node_modules files to their declaration files', async () => {
      await writeFiles({
        'node_modules/lib/package.json': {
          exports: { '.': { types: './types/lib.d.ts', default: './fesm2022/lib.mjs' } },
        },
        'node_modules/lib/types/lib.d.ts': '',
        'node_modules/lib/fesm2022/lib.mjs': '',
      });
      const resolveSpy = jasmine.createSpy<ResolveFn>('resolve').and.resolveTo({
        path: join(root, 'node_modules', 'lib', 'fesm2022', 'lib.mjs'),
        external: false,
      });
      const host = new TransformAnalyzerHost(createHostOptions(resolveSpy));

      expect(
        await host.resolve([{ importer, specifier: 'lib', kind: 'import', typeOnly: false }]),
      ).toEqual([
        {
          id: join(root, 'node_modules', 'lib', 'types', 'lib.d.ts'),
          idKind: 'path',
          format: 'dts',
          external: true,
        },
      ]);
    });

    it('resolves library files outside of node_modules to their declaration files', async () => {
      const manifest = {
        name: 'lib',
        exports: {
          '.': { types: './types/lib.d.ts', default: './fesm2022/lib.mjs' },
          './testing': { types: './types/testing.d.ts', default: './fesm2022/testing.mjs' },
        },
      };
      await writeFiles({
        'dist/lib/package.json': manifest,
        'dist/lib/types/lib.d.ts': '',
        'dist/lib/types/testing.d.ts': '',
        // A published version of the same package must not be used in place of the resolved one
        'node_modules/lib/package.json': manifest,
        'node_modules/lib/types/lib.d.ts': '',
      });
      const resolveSpy = jasmine
        .createSpy<ResolveFn>('resolve')
        .and.callFake(async (specifier) => ({
          path: join(
            root,
            'dist/lib/fesm2022',
            specifier.endsWith('testing') ? 'testing.mjs' : 'lib.mjs',
          ),
          external: false,
        }));
      const host = new TransformAnalyzerHost(createHostOptions(resolveSpy));

      expect(
        await host.resolve([
          { importer, specifier: 'lib', kind: 'import', typeOnly: false },
          { importer, specifier: 'lib/testing', kind: 'import', typeOnly: false },
          { importer, specifier: '@alias/testing', kind: 'import', typeOnly: false },
        ]),
      ).toEqual([
        {
          id: join(root, 'dist', 'lib', 'types', 'lib.d.ts'),
          idKind: 'path',
          format: 'dts',
          external: false,
        },
        {
          id: join(root, 'dist', 'lib', 'types', 'testing.d.ts'),
          idKind: 'path',
          format: 'dts',
          external: false,
        },
        {
          id: join(root, 'dist', 'lib', 'types', 'testing.d.ts'),
          idKind: 'path',
          format: 'dts',
          external: false,
        },
      ]);
    });

    it('resolves aliases of node_modules packages to their declaration files', async () => {
      await writeFiles({
        'node_modules/lib/package.json': {
          name: 'lib',
          exports: { '.': { types: './types/lib.d.ts', default: './fesm2022/lib.mjs' } },
        },
        'node_modules/lib/types/lib.d.ts': '',
      });
      const host = new TransformAnalyzerHost(
        createHostOptions(async () => ({
          path: join(root, 'node_modules', 'lib', 'fesm2022', 'lib.mjs'),
          external: false,
        })),
      );
      const expected = {
        id: join(root, 'node_modules', 'lib', 'types', 'lib.d.ts'),
        idKind: 'path' as const,
        format: 'dts' as const,
        external: true,
      };

      expect(
        await host.resolve([
          { importer, specifier: '@alias', kind: 'import', typeOnly: false },
          { importer, specifier: '#lib', kind: 'import', typeOnly: false },
        ]),
      ).toEqual([expected, expected]);
    });

    it('resolves local JavaScript files to adjacent declaration files when present', async () => {
      await writeFiles({
        'src/app/typed.js': '',
        'src/app/typed.d.ts': '',
        'src/app/untyped.js': '',
      });
      const host = new TransformAnalyzerHost(
        createHostOptions(async (specifier) => ({
          path: join(root, 'src', 'app', specifier),
          external: false,
        })),
      );

      expect(
        await host.resolve([
          { importer, specifier: './typed.js', kind: 'import', typeOnly: false },
          { importer, specifier: './untyped.js', kind: 'import', typeOnly: false },
        ]),
      ).toEqual([
        {
          id: join(root, 'src', 'app', 'typed.d.ts'),
          idKind: 'path',
          format: 'dts',
          external: false,
        },
        { id: join(root, 'src', 'app', 'untyped.js'), idKind: 'path', external: false },
      ]);
    });

    it('resolves imports from local declaration files in the same way as source files', async () => {
      await writeFiles({
        'src/app/types.d.ts': '',
        'src/app/other.d.ts': '',
      });
      const model = join(root, 'src', 'app', 'model.ts');
      const replacement = join(root, 'src', 'app', 'model.prod.ts');
      const host = new TransformAnalyzerHost(
        createHostOptions(
          async (specifier) =>
            specifier === './model' ? { path: model, external: false } : undefined,
          { [model]: replacement },
        ),
      );
      const dtsImporter = join(root, 'src', 'app', 'types.d.ts');

      const [other, otherFromSource, replaced] = await host.resolve([
        { importer: dtsImporter, specifier: './other', kind: 'import', typeOnly: false },
        { importer, specifier: './other', kind: 'import', typeOnly: false },
        { importer: dtsImporter, specifier: './model', kind: 'import', typeOnly: false },
      ]);

      expect(other).toEqual({
        id: join(root, 'src', 'app', 'other.d.ts'),
        idKind: 'path',
        format: 'dts',
        external: false,
      });
      expect(other).toEqual(otherFromSource);
      expect(replaced).toEqual({ id: replacement, idKind: 'path', external: false });
    });

    it('resolves imports from library declaration files directly through DeclarationResolver', async () => {
      await writeFiles({
        'node_modules/lib/types/lib.d.ts': '',
        'node_modules/lib/types/_chunk.d.ts': '',
      });
      const resolveSpy = jasmine.createSpy<ResolveFn>('resolve');
      const host = new TransformAnalyzerHost(createHostOptions(resolveSpy));
      const dtsImporter = join(root, 'node_modules', 'lib', 'types', 'lib.d.ts');

      expect(
        await host.resolve([
          { importer: dtsImporter, specifier: './_chunk.js', kind: 'import', typeOnly: false },
        ]),
      ).toEqual([
        {
          id: join(root, 'node_modules', 'lib', 'types', '_chunk.d.ts'),
          idKind: 'path',
          format: 'dts',
          external: true,
        },
      ]);
      expect(resolveSpy).not.toHaveBeenCalled();
    });

    it('falls back to DeclarationResolver for declaration-only modules the bundler skips', async () => {
      await writeFiles({
        'src/app/models.d.ts': 'export interface Model {}',
      });
      const resolveSpy = jasmine.createSpy<ResolveFn>('resolve').and.resolveTo(undefined);
      const host = new TransformAnalyzerHost(createHostOptions(resolveSpy));

      expect(
        await host.resolve([
          { importer, specifier: './models', kind: 'import', typeOnly: true },
          { importer, specifier: './missing', kind: 'import', typeOnly: true },
        ]),
      ).toEqual([
        {
          id: join(root, 'src', 'app', 'models.d.ts'),
          idKind: 'path',
          format: 'dts',
          external: false,
        },
        null,
      ]);
    });

    it('uses the updated hostOptions after setHostOptions is called', async () => {
      const first = join(root, 'src', 'first.ts');
      const second = join(root, 'src', 'second.ts');
      const firstResolve = jasmine
        .createSpy<ResolveFn>('firstResolve')
        .and.resolveTo({ path: first, external: false });
      const secondResolve = jasmine
        .createSpy<ResolveFn>('secondResolve')
        .and.resolveTo({ path: second, external: false });

      const host = new TransformAnalyzerHost(
        createHostOptions(firstResolve, { [first]: join(root, 'src', 'replaced.ts') }),
      );
      host.setHostOptions(createHostOptions(secondResolve));

      expect(
        await host.resolve([{ importer, specifier: '../x', kind: 'import', typeOnly: false }]),
      ).toEqual([{ id: second, idKind: 'path', external: false }]);
      expect(firstResolve).not.toHaveBeenCalled();
      expect(secondResolve).toHaveBeenCalledTimes(1);
    });
  });

  describe('resolveResource', () => {
    it('resolves existing templates and stylesheets relative to the containing file', async () => {
      await writeFiles({
        'src/app/app.html': '<p>hi</p>',
        'src/app/app.scss': 'p { color: red; }',
      });
      const host = new TransformAnalyzerHost(createHostOptions(async () => undefined));

      expect(
        await host.resolveResource([
          { containingFile: importer, url: './app.html', kind: 'template' },
          { containingFile: importer, url: './app.scss', kind: 'style' },
          { containingFile: importer, url: './missing.html', kind: 'template' },
        ]),
      ).toEqual([
        { id: join(root, 'src', 'app', 'app.html'), idKind: 'path' },
        { id: join(root, 'src', 'app', 'app.scss'), idKind: 'path' },
        null,
      ]);
    });

    it('rejects TypeScript files used as component resources', async () => {
      await writeFiles({
        'src/app/styles.ts': 'export const s = "";',
        'src/app/styles.mts': 'export const s = "";',
        'src/app/styles.cts': 'export const s = "";',
        'src/app/view.tsx': 'export const v = null;',
      });
      const host = new TransformAnalyzerHost(createHostOptions(async () => undefined));

      expect(
        await host.resolveResource([
          { containingFile: importer, url: './styles.ts', kind: 'style' },
          { containingFile: importer, url: './styles.mts', kind: 'style' },
          { containingFile: importer, url: './styles.cts', kind: 'style' },
          { containingFile: importer, url: './view.tsx', kind: 'template' },
        ]),
      ).toEqual([null, null, null, null]);
    });
  });

  describe('load and caching', () => {
    it('loads modules and templates and returns empty text for external stylesheets', async () => {
      const template = join(root, 'src', 'app', 'app.html');
      const style = join(root, 'src', 'app', 'app.scss');
      await writeFiles({
        'src/app/app.ts': 'export class App {}',
        'src/app/app.html': '<h1>Hello</h1>',
        'src/app/app.scss': '$c: red; h1 { color: $c; }',
      });
      const host = new TransformAnalyzerHost(createHostOptions(async () => undefined));

      expect(
        await host.load([
          { id: importer, kind: 'module', external: false },
          { id: template, kind: 'template', external: false },
          { id: style, kind: 'style', external: false },
          { id: join(root, 'src', 'app', 'missing.ts'), kind: 'module', external: false },
        ]),
      ).toEqual([{ code: 'export class App {}' }, { code: '<h1>Hello</h1>' }, { code: '' }, null]);
      expect(host.getFileContent(importer)).toBe('export class App {}');
      expect(host.getFileContent(template)).toBe('<h1>Hello</h1>');
      expect(host.getFileContent(style)).toBeUndefined();
    });

    it('removes a leading byte order mark from loaded text', async () => {
      const template = join(root, 'src', 'app', 'app.html');
      await writeFiles({ 'src/app/app.html': '\uFEFF<h1>Hello</h1>' });
      const host = new TransformAnalyzerHost(createHostOptions(async () => undefined));

      expect(await host.load([{ id: template, kind: 'template', external: false }])).toEqual([
        { code: '<h1>Hello</h1>' },
      ]);
      // Diagnostic spans are relative to the text that was provided to the analyzer
      expect(host.getFileContent(template)).toBe('<h1>Hello</h1>');
    });

    it('returns a host error item when reading a path fails with a non-missing error', async () => {
      await mkdir(join(root, 'src', 'dir'), { recursive: true });
      const host = new TransformAnalyzerHost(createHostOptions(async () => undefined));

      const [result] = await host.load([
        { id: join(root, 'src', 'dir'), kind: 'module', external: false },
      ]);

      expect(result).toEqual({ error: jasmine.any(String) });
    });

    it('caches loaded content until invalidated and clears declaration manifests on package.json change', async () => {
      await writeFiles({ 'src/app/app.ts': 'const v = 1;' });
      const declarationResolver = new DeclarationResolver();
      const clearSpy = spyOn(declarationResolver, 'clear');
      const host = new TransformAnalyzerHost(
        createHostOptions(async () => undefined),
        declarationResolver,
      );

      expect(await host.load([{ id: importer, kind: 'module', external: false }])).toEqual([
        { code: 'const v = 1;' },
      ]);

      await writeFiles({ 'src/app/app.ts': 'const v = 2;' });
      expect(await host.load([{ id: importer, kind: 'module', external: false }])).toEqual([
        { code: 'const v = 1;' },
      ]);

      host.invalidate([importer]);
      expect(clearSpy).not.toHaveBeenCalled();
      expect(host.getFileContent(importer)).toBeUndefined();
      expect(await host.load([{ id: importer, kind: 'module', external: false }])).toEqual([
        { code: 'const v = 2;' },
      ]);

      host.invalidate([join(root, 'node_modules', 'lib', 'package.json')]);
      expect(clearSpy).toHaveBeenCalledTimes(1);
    });
  });
});
