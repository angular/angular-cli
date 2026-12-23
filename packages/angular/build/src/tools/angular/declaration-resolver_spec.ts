/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import assert from 'node:assert';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DeclarationResolver } from './declaration-resolver';

describe('DeclarationResolver', () => {
  let root: string;
  let importer: string;

  beforeEach(async () => {
    const baseTmpDir = process.env['TEST_TMPDIR'];
    assert(baseTmpDir, 'TEST_TMPDIR is not set');
    // The temporary directory can be reached through a symbolic link on some platforms
    root = await realpath(await mkdtemp(join(baseTmpDir, 'angular-cli-declaration-resolver-')));
    importer = join(root, 'src', 'app', 'app.ts');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /** Writes files relative to the root. An object is written as JSON. */
  async function writeFiles(files: Record<string, string | object>): Promise<void> {
    for (const [file, content] of Object.entries(files)) {
      const path = join(root, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, typeof content === 'string' ? content : JSON.stringify(content));
    }
  }

  describe('packages with an exports field', () => {
    it('resolves the root and a subpath through the types condition', async () => {
      await writeFiles({
        'node_modules/lib/package.json': {
          exports: {
            '.': { types: './types/lib.d.ts', default: './fesm2022/lib.mjs' },
            './testing': { types: './types/testing.d.ts', default: './fesm2022/testing.mjs' },
          },
        },
        'node_modules/lib/types/lib.d.ts': '',
        'node_modules/lib/types/testing.d.ts': '',
      });
      const resolver = new DeclarationResolver();

      expect(await resolver.resolve('lib', importer)).toBe(
        join(root, 'node_modules', 'lib', 'types', 'lib.d.ts'),
      );
      expect(await resolver.resolve('lib/testing', importer)).toBe(
        join(root, 'node_modules', 'lib', 'types', 'testing.d.ts'),
      );
    });

    it('resolves a scoped package', async () => {
      await writeFiles({
        'node_modules/@scope/lib/package.json': {
          exports: { './http': { types: './types/http.d.ts', default: './fesm2022/http.mjs' } },
        },
        'node_modules/@scope/lib/types/http.d.ts': '',
      });

      expect(await new DeclarationResolver().resolve('@scope/lib/http', importer)).toBe(
        join(root, 'node_modules', '@scope', 'lib', 'types', 'http.d.ts'),
      );
    });

    it('resolves through nested conditions in the order they are defined', async () => {
      await writeFiles({
        'node_modules/lib/package.json': {
          exports: {
            '.': {
              custom: { types: './custom.d.ts', default: './custom.mjs' },
              import: { node: './node.mjs', default: { types: './import.d.ts' } },
              default: './index.js',
            },
          },
        },
        'node_modules/lib/custom.d.ts': '',
        'node_modules/lib/import.d.ts': '',
      });

      expect(await new DeclarationResolver().resolve('lib', importer)).toBe(
        join(root, 'node_modules', 'lib', 'import.d.ts'),
      );
      expect(
        await new DeclarationResolver({ conditions: ['custom'] }).resolve('lib', importer),
      ).toBe(join(root, 'node_modules', 'lib', 'custom.d.ts'));
    });

    it('resolves a subpath pattern with the most specific pattern', async () => {
      await writeFiles({
        'node_modules/lib/package.json': {
          exports: {
            './locales/*': { types: './locales/*.d.ts', default: './locales/*.js' },
            './locales/global/*': { types: './global/*.d.ts', default: './global/*.js' },
          },
        },
        'node_modules/lib/locales/de.d.ts': '',
        'node_modules/lib/global/de.d.ts': '',
      });
      const resolver = new DeclarationResolver();

      expect(await resolver.resolve('lib/locales/de', importer)).toBe(
        join(root, 'node_modules', 'lib', 'locales', 'de.d.ts'),
      );
      // Both patterns match and only the target of the more specific pattern exists
      expect(await resolver.resolve('lib/locales/global/de', importer)).toBe(
        join(root, 'node_modules', 'lib', 'global', 'de.d.ts'),
      );
    });

    it('resolves a JavaScript target to the declaration file next to it', async () => {
      await writeFiles({
        'node_modules/lib/package.json': { exports: './dist/index.mjs', types: './other.d.ts' },
        'node_modules/lib/dist/index.mjs': '',
        'node_modules/lib/dist/index.d.mts': '',
        'node_modules/lib/other.d.ts': '',
      });

      expect(await new DeclarationResolver().resolve('lib', importer)).toBe(
        join(root, 'node_modules', 'lib', 'dist', 'index.d.mts'),
      );
    });

    it('does not resolve a subpath that is not exported', async () => {
      await writeFiles({
        'node_modules/lib/package.json': {
          exports: { '.': { types: './index.d.ts' } },
          types: './index.d.ts',
        },
        'node_modules/lib/index.d.ts': '',
        'node_modules/lib/internal.d.ts': '',
      });

      expect(await new DeclarationResolver().resolve('lib/internal', importer)).toBeUndefined();
    });

    it('resolves a shorthand condition object for the root only', async () => {
      await writeFiles({
        'node_modules/lib/package.json': {
          exports: { types: './types/lib.d.ts', default: './dist/lib.js' },
        },
        'node_modules/lib/types/lib.d.ts': '',
        'node_modules/lib/other.d.ts': '',
      });
      const resolver = new DeclarationResolver();

      expect(await resolver.resolve('lib', importer)).toBe(
        join(root, 'node_modules', 'lib', 'types', 'lib.d.ts'),
      );
      expect(await resolver.resolve('lib/other', importer)).toBeUndefined();
    });

    it('continues to subsequent conditions when an earlier target has no declaration file', async () => {
      await writeFiles({
        'node_modules/lib/package.json': {
          exports: {
            '.': {
              import: './dist/index.js',
              types: './types/index.d.ts',
            },
            './missing-types': {
              types: './types/missing.d.ts',
              default: './dist/fallback.js',
            },
          },
        },
        'node_modules/lib/dist/index.js': '',
        'node_modules/lib/types/index.d.ts': '',
        'node_modules/lib/dist/fallback.d.ts': '',
      });
      const resolver = new DeclarationResolver();

      expect(await resolver.resolve('lib', importer)).toBe(
        join(root, 'node_modules', 'lib', 'types', 'index.d.ts'),
      );
      expect(await resolver.resolve('lib/missing-types', importer)).toBe(
        join(root, 'node_modules', 'lib', 'dist', 'fallback.d.ts'),
      );
    });

    it('resolves the first target in a fallback array that has a declaration file', async () => {
      await writeFiles({
        'node_modules/lib/package.json': {
          exports: {
            '.': ['./dist/index.js', './types/index.d.ts'],
          },
        },
        'node_modules/lib/dist/index.js': '',
        'node_modules/lib/types/index.d.ts': '',
      });

      expect(await new DeclarationResolver().resolve('lib', importer)).toBe(
        join(root, 'node_modules', 'lib', 'types', 'index.d.ts'),
      );
    });

    it('stops at an explicit null target in a matching condition or subpath', async () => {
      await writeFiles({
        'node_modules/lib/package.json': {
          exports: {
            './net': { browser: null, default: './net.d.ts' },
            './nested': { import: { types: null }, default: './nested.d.ts' },
            './*': './*.d.ts',
            './internal/*': null,
          },
        },
        'node_modules/lib/net.d.ts': '',
        'node_modules/lib/nested.d.ts': '',
        'node_modules/lib/internal/secret.d.ts': '',
      });
      const resolver = new DeclarationResolver({ conditions: ['browser'] });

      expect(await resolver.resolve('lib/net', importer)).toBeUndefined();
      expect(await resolver.resolve('lib/nested', importer)).toBeUndefined();
      expect(await resolver.resolve('lib/internal/secret', importer)).toBeUndefined();
    });

    it('preserves literal dollar signs in wildcard pattern matches', async () => {
      await writeFiles({
        'node_modules/lib/package.json': {
          exports: { './*': './dist/*.d.ts' },
        },
        'node_modules/lib/dist/foo$$bar.d.ts': '',
      });

      expect(await new DeclarationResolver().resolve('lib/foo$$bar', importer)).toBe(
        join(root, 'node_modules', 'lib', 'dist', 'foo$$bar.d.ts'),
      );
    });

    it('does not resolve a target that is outside of the package', async () => {
      await writeFiles({
        'node_modules/lib/package.json': {
          exports: { '.': { types: '../other/index.d.ts' }, './*': { types: './*.d.ts' } },
        },
        'node_modules/other/index.d.ts': '',
        'node_modules/lib/node_modules/other/index.d.ts': '',
      });
      const resolver = new DeclarationResolver();

      expect(await resolver.resolve('lib', importer)).toBeUndefined();
      expect(await resolver.resolve('lib/../other/index', importer)).toBeUndefined();
      expect(await resolver.resolve('lib/node_modules/other/index', importer)).toBeUndefined();
    });
  });

  describe('packages without an exports field', () => {
    it('resolves the root through the types field', async () => {
      await writeFiles({
        'node_modules/lib/package.json': { types: 'lib/main.d.ts', main: 'lib/main.js' },
        'node_modules/lib/lib/main.d.ts': '',
      });

      expect(await new DeclarationResolver().resolve('lib', importer)).toBe(
        join(root, 'node_modules', 'lib', 'lib', 'main.d.ts'),
      );
    });

    it('resolves the root through the typings field', async () => {
      await writeFiles({
        'node_modules/lib/package.json': { typings: './types/lib.d.ts' },
        'node_modules/lib/types/lib.d.ts': '',
      });

      expect(await new DeclarationResolver().resolve('lib', importer)).toBe(
        join(root, 'node_modules', 'lib', 'types', 'lib.d.ts'),
      );
    });

    it('resolves the root to the declaration file next to the main file', async () => {
      await writeFiles({
        'node_modules/lib/package.json': { main: 'dist/lib.cjs' },
        'node_modules/lib/dist/lib.d.cts': '',
      });

      expect(await new DeclarationResolver().resolve('lib', importer)).toBe(
        join(root, 'node_modules', 'lib', 'dist', 'lib.d.cts'),
      );
    });

    it('resolves the root when types, typings, or main refers to a directory', async () => {
      await writeFiles({
        'node_modules/with-types/package.json': { types: './types' },
        'node_modules/with-types/types/index.d.ts': '',
        'node_modules/with-main/package.json': { main: 'dist' },
        'node_modules/with-main/dist/index.d.ts': '',
        'node_modules/with-dot/package.json': { main: '.' },
        'node_modules/with-dot/index.d.ts': '',
      });
      const resolver = new DeclarationResolver();

      expect(await resolver.resolve('with-types', importer)).toBe(
        join(root, 'node_modules', 'with-types', 'types', 'index.d.ts'),
      );
      expect(await resolver.resolve('with-main', importer)).toBe(
        join(root, 'node_modules', 'with-main', 'dist', 'index.d.ts'),
      );
      expect(await resolver.resolve('with-dot', importer)).toBe(
        join(root, 'node_modules', 'with-dot', 'index.d.ts'),
      );
    });

    it('ignores an empty types or main field instead of probing outside the package', async () => {
      await writeFiles({
        'node_modules/lib/package.json': { types: '', main: '' },
        'node_modules/lib.d.ts': '',
      });

      expect(await new DeclarationResolver().resolve('lib', importer)).toBeUndefined();
    });

    it('resolves the root to the index declaration file', async () => {
      await writeFiles({
        'node_modules/lib/package.json': {},
        'node_modules/lib/index.d.ts': '',
      });

      expect(await new DeclarationResolver().resolve('lib', importer)).toBe(
        join(root, 'node_modules', 'lib', 'index.d.ts'),
      );
    });

    it('resolves a subpath to a file, an index file, or a nested package', async () => {
      await writeFiles({
        'node_modules/lib/package.json': {},
        'node_modules/lib/operators.d.ts': '',
        'node_modules/lib/ajax/index.d.ts': '',
        'node_modules/lib/testing/package.json': { typings: '../types/testing.d.ts' },
        'node_modules/lib/types/testing.d.ts': '',
      });
      const resolver = new DeclarationResolver();

      expect(await resolver.resolve('lib/operators', importer)).toBe(
        join(root, 'node_modules', 'lib', 'operators.d.ts'),
      );
      expect(await resolver.resolve('lib/ajax', importer)).toBe(
        join(root, 'node_modules', 'lib', 'ajax', 'index.d.ts'),
      );
      expect(await resolver.resolve('lib/testing', importer)).toBe(
        join(root, 'node_modules', 'lib', 'types', 'testing.d.ts'),
      );
    });
  });

  describe('package lookup', () => {
    it('uses the closest node_modules directory that contains the package', async () => {
      await writeFiles({
        'node_modules/lib/package.json': { types: 'index.d.ts' },
        'node_modules/lib/index.d.ts': '',
        'node_modules/other/package.json': { types: 'index.d.ts' },
        'node_modules/other/index.d.ts': '',
        'src/node_modules/lib/package.json': { types: 'index.d.ts' },
        'src/node_modules/lib/index.d.ts': '',
      });
      const resolver = new DeclarationResolver();

      expect(await resolver.resolve('lib', importer)).toBe(
        join(root, 'src', 'node_modules', 'lib', 'index.d.ts'),
      );
      expect(await resolver.resolve('other', importer)).toBe(
        join(root, 'node_modules', 'other', 'index.d.ts'),
      );
    });

    it('returns undefined for a package that is not installed', async () => {
      expect(
        await new DeclarationResolver().resolve('angular-cli-missing-package', importer),
      ).toBeUndefined();
    });

    it('returns undefined for a package without declaration files', async () => {
      await writeFiles({
        'node_modules/lib/package.json': { main: 'index.js' },
        'node_modules/lib/index.js': '',
      });

      expect(await new DeclarationResolver().resolve('lib', importer)).toBeUndefined();
    });

    it('returns undefined for a package with a package.json file that is not valid', async () => {
      await writeFiles({
        'node_modules/lib/package.json': '{ "types": ',
        'node_modules/lib/index.d.ts': '',
      });

      expect(await new DeclarationResolver().resolve('lib', importer)).toBeUndefined();
    });

    it('resolves self-referencing imports through the enclosing package exports', async () => {
      await writeFiles({
        'libs/my-lib/package.json': {
          name: '@scope/my-lib',
          exports: { '.': { types: './types/index.d.ts' } },
        },
        'libs/my-lib/types/index.d.ts': '',
        'libs/my-lib/types/testing.d.ts': '',
        'node_modules/@scope/my-lib/package.json': {
          name: '@scope/my-lib',
          exports: {
            '.': { types: './types/index.d.ts' },
            './internal': { types: './types/internal.d.ts' },
          },
        },
        'node_modules/@scope/my-lib/types/index.d.ts': '',
        'node_modules/@scope/my-lib/types/internal.d.ts': '',
      });
      const resolver = new DeclarationResolver();
      const entry = join(root, 'libs', 'my-lib', 'types', 'testing.d.ts');

      expect(await resolver.resolve('@scope/my-lib', entry)).toBe(
        join(root, 'libs', 'my-lib', 'types', 'index.d.ts'),
      );
      // Do not fall through to an outer node_modules copy for an unexported self-reference
      expect(await resolver.resolve('@scope/my-lib/internal', entry)).toBeUndefined();
    });

    it('does not resolve self-references without exports or across a node_modules boundary', async () => {
      await writeFiles({
        'package.json': { name: 'app', exports: { '.': { types: './index.d.ts' } } },
        'index.d.ts': '',
        'no-exports/package.json': { name: 'lib' },
        'no-exports/src/a.ts': '',
        'node_modules/lib/package.json': { types: './index.d.ts' },
        'node_modules/lib/index.d.ts': '',
        'node_modules/orphan/index.d.ts': '',
      });
      const resolver = new DeclarationResolver();

      expect(await resolver.resolve('lib', join(root, 'no-exports', 'src', 'a.ts'))).toBe(
        join(root, 'node_modules', 'lib', 'index.d.ts'),
      );
      expect(
        await resolver.resolve('app', join(root, 'node_modules', 'orphan', 'index.d.ts')),
      ).toBeUndefined();
    });

    it('returns undefined for invalid package specifier segments', async () => {
      await writeFiles({
        'node_modules/package.json': { types: './index.d.ts' },
        'node_modules/index.d.ts': '',
        'node_modules/lib/package.json': { types: './index.d.ts' },
        'node_modules/lib/index.d.ts': '',
        'node_modules/other/package.json': { types: './index.d.ts' },
        'node_modules/other/index.d.ts': '',
      });
      const resolver = new DeclarationResolver();

      expect(await resolver.resolve('@scope/..', importer)).toBeUndefined();
      expect(await resolver.resolve('@scope/.', importer)).toBeUndefined();
      expect(await resolver.resolve('lib\\..\\other', importer)).toBeUndefined();
      expect(await resolver.resolve('lib/../other/index', importer)).toBeUndefined();
      expect(await resolver.resolve('lib/./index', importer)).toBeUndefined();
      expect(await resolver.resolve('lib/sub\\..\\..\\other/index', importer)).toBeUndefined();
    });

    it('returns undefined for a package imports specifier', async () => {
      expect(await new DeclarationResolver().resolve('#internal', importer)).toBeUndefined();
    });

    it('caches package.json content until cleared', async () => {
      await writeFiles({
        'node_modules/lib/package.json': { types: 'first.d.ts' },
        'node_modules/lib/first.d.ts': '',
        'node_modules/lib/second.d.ts': '',
      });
      const resolver = new DeclarationResolver();
      const first = join(root, 'node_modules', 'lib', 'first.d.ts');

      expect(await resolver.resolve('lib', importer)).toBe(first);

      await writeFiles({ 'node_modules/lib/package.json': { types: 'second.d.ts' } });
      expect(await resolver.resolve('lib', importer)).toBe(first);

      resolver.clear();
      expect(await resolver.resolve('lib', importer)).toBe(
        join(root, 'node_modules', 'lib', 'second.d.ts'),
      );
    });
  });

  describe('relative specifiers', () => {
    it('resolves the JavaScript file named by a declaration file', async () => {
      await writeFiles({
        'node_modules/lib/types/lib.d.ts': '',
        'node_modules/lib/types/_chunk.d.ts': '',
        'node_modules/lib/types/_module.d.mts': '',
      });
      const resolver = new DeclarationResolver();
      const declaration = join(root, 'node_modules', 'lib', 'types', 'lib.d.ts');

      expect(await resolver.resolve('./_chunk.js', declaration)).toBe(
        join(root, 'node_modules', 'lib', 'types', '_chunk.d.ts'),
      );
      expect(await resolver.resolve('./_module.mjs', declaration)).toBe(
        join(root, 'node_modules', 'lib', 'types', '_module.d.mts'),
      );
    });

    it('resolves a specifier without a file extension', async () => {
      await writeFiles({
        'node_modules/lib/types/lib.d.ts': '',
        'node_modules/lib/shared.d.ts': '',
        'node_modules/lib/types/internal/index.d.ts': '',
      });
      const resolver = new DeclarationResolver();
      const declaration = join(root, 'node_modules', 'lib', 'types', 'lib.d.ts');

      expect(await resolver.resolve('../shared', declaration)).toBe(
        join(root, 'node_modules', 'lib', 'shared.d.ts'),
      );
      expect(await resolver.resolve('./internal', declaration)).toBe(
        join(root, 'node_modules', 'lib', 'types', 'internal', 'index.d.ts'),
      );
    });

    it('returns undefined when a declaration file is not found', async () => {
      await writeFiles({ 'node_modules/lib/types/lib.d.ts': '' });

      expect(
        await new DeclarationResolver().resolve(
          './missing.js',
          join(root, 'node_modules', 'lib', 'types', 'lib.d.ts'),
        ),
      ).toBeUndefined();
    });
  });

  describe('resolveFromFile', () => {
    it('finds the subpath of an aliased package from its exports', async () => {
      await writeFiles({
        'lib/package.json': {
          name: 'lib',
          exports: {
            './package.json': './package.json',
            '.': { types: './types/lib.d.ts', default: './fesm2022/lib.mjs' },
            './http': {
              types: './types/http.d.ts',
              node: { import: './fesm2022/http-node.mjs' },
              default: ['./fesm2022/http.mjs'],
            },
            './locales/*': { types: './types/locales/*.d.ts', default: './locales/*.js' },
          },
        },
        'lib/types/lib.d.ts': '',
        'lib/types/http.d.ts': '',
        'lib/types/locales/de.d.ts': '',
      });
      const resolver = new DeclarationResolver();
      const file = (path: string) => join(root, 'lib', path);

      expect(await resolver.resolveFromFile(file('fesm2022/lib.mjs'), '@alias')).toBe(
        file('types/lib.d.ts'),
      );
      expect(await resolver.resolveFromFile(file('fesm2022/http.mjs'), '@alias/http')).toBe(
        file('types/http.d.ts'),
      );
      expect(await resolver.resolveFromFile(file('fesm2022/http-node.mjs'), '#http')).toBe(
        file('types/http.d.ts'),
      );
      expect(await resolver.resolveFromFile(file('locales/de.js'), '@alias/de')).toBe(
        file('types/locales/de.d.ts'),
      );
      // Not reachable through the exports of the package
      expect(
        await resolver.resolveFromFile(file('fesm2022/_chunk.mjs'), '@alias/chunk'),
      ).toBeUndefined();
    });

    it('uses the subpath of the specifier when it names the owning package', async () => {
      await writeFiles({
        'lib/package.json': {
          name: 'lib',
          exports: {
            '.': { types: './lib.d.ts', default: './shared.mjs' },
            './testing': { types: './testing.d.ts', default: './shared.mjs' },
          },
        },
        'lib/lib.d.ts': '',
        'lib/testing.d.ts': '',
      });

      expect(
        await new DeclarationResolver().resolveFromFile(
          join(root, 'lib', 'shared.mjs'),
          'lib/testing',
        ),
      ).toBe(join(root, 'lib', 'testing.d.ts'));
    });

    it('uses the entry point fields of a package without exports', async () => {
      await writeFiles({
        'lib/package.json': { name: 'lib', module: 'esm/index', types: 'types/index.d.ts' },
        // Only defines the module format of the directory
        'lib/esm/package.json': { type: 'module' },
        'lib/types/index.d.ts': '',
      });

      expect(
        await new DeclarationResolver().resolveFromFile(
          join(root, 'lib', 'esm', 'index.js'),
          '@alias',
        ),
      ).toBe(join(root, 'lib', 'types', 'index.d.ts'));
    });

    it('uses an adjacent declaration file for a file that is not a package entry point', async () => {
      await writeFiles({
        'package.json': { name: 'app' },
        'src/legacy.d.ts': '',
      });
      const resolver = new DeclarationResolver();
      const file = join(root, 'src', 'legacy.js');

      expect(await resolver.resolveFromFile(file, '../legacy.js')).toBe(
        join(root, 'src', 'legacy.d.ts'),
      );
      expect(await resolver.resolveFromFile(file, '@app/legacy')).toBe(
        join(root, 'src', 'legacy.d.ts'),
      );
    });
  });

  describe('symbolic links', () => {
    beforeEach(async () => {
      // The layout that is used by package managers that link packages from a shared store
      await writeFiles({
        'store/lib/package.json': { types: 'index.d.ts' },
        'store/lib/index.d.ts': '',
      });
      await mkdir(join(root, 'node_modules'), { recursive: true });
      await symlink(join(root, 'store', 'lib'), join(root, 'node_modules', 'lib'), 'junction');
    });

    it('returns the real path of the declaration file', async () => {
      expect(await new DeclarationResolver().resolve('lib', importer)).toBe(
        join(root, 'store', 'lib', 'index.d.ts'),
      );
    });

    it('returns the linked path when symbolic links are preserved', async () => {
      const resolver = new DeclarationResolver({ preserveSymlinks: true });

      expect(await resolver.resolve('lib', importer)).toBe(
        join(root, 'node_modules', 'lib', 'index.d.ts'),
      );
    });
  });
});
