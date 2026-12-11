/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import assert from 'node:assert';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { toPosixPath } from '../../../utils/path';
import {
  type LibraryImportValidationOptions,
  collectNonRelativeInternalImportDiagnostics,
} from './library-imports';

describe('collectNonRelativeInternalImportDiagnostics', () => {
  let tempRoot: string;

  beforeEach(async () => {
    const baseTmpDir = process.env['TEST_TMPDIR'];
    assert(baseTmpDir, 'TEST_TMPDIR is not set');
    tempRoot = toPosixPath(await mkdtemp(join(baseTmpDir, 'angular-cli-lib-imports-')));
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  async function writeWorkspaceFiles(files: Record<string, string>): Promise<void> {
    for (const [relativePath, content] of Object.entries(files)) {
      const fullPath = join(tempRoot, relativePath);
      await mkdir(dirname(fullPath), { recursive: true });
      await writeFile(fullPath, content, 'utf8');
    }
  }

  function runValidation(
    rootFileRelPaths: string[],
    compilerOptions: ts.CompilerOptions,
    projectRelPath: string,
    allowedSpecifiers: readonly string[],
  ): ts.Diagnostic[] {
    const projectRoot = toPosixPath(join(tempRoot, projectRelPath));
    const rootNames = rootFileRelPaths.map((file) => toPosixPath(join(tempRoot, file)));
    const host = ts.createIncrementalCompilerHost(compilerOptions);
    const cache = ts.createModuleResolutionCache(
      host.getCurrentDirectory(),
      host.getCanonicalFileName.bind(host),
      compilerOptions,
    );
    host.getModuleResolutionCache = () => cache;

    const program = ts.createProgram(rootNames, compilerOptions, host);
    const validation: LibraryImportValidationOptions = {
      projectRoot,
      allowedSpecifiers: new Set(allowedSpecifiers),
    };

    const diagnostics: ts.Diagnostic[] = [];
    for (const sourceFile of program.getSourceFiles()) {
      for (const diagnostic of collectNonRelativeInternalImportDiagnostics(
        ts,
        sourceFile,
        compilerOptions,
        host,
        validation,
      )) {
        diagnostics.push(diagnostic);
      }
    }

    return diagnostics;
  }

  it('reports an error when a tsconfig paths alias resolves to an internal library file', async () => {
    await writeWorkspaceFiles({
      'projects/lib/src/public-api.ts': `export * from 'src/lib/helper';\n`,
      'projects/lib/src/lib/helper.ts': `export const VALUE = 1;\n`,
    });

    const projectRoot = toPosixPath(join(tempRoot, 'projects/lib'));
    const diagnostics = runValidation(
      ['projects/lib/src/public-api.ts'],
      {
        module: ts.ModuleKind.Preserve,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        paths: { 'src/*': [`${projectRoot}/src/*`] },
      },
      'projects/lib',
      ['my-lib', 'my-lib/package.json'],
    );

    expect(diagnostics.length).toBe(1);
    expect(diagnostics[0].category).toBe(ts.DiagnosticCategory.Error);
    expect(diagnostics[0].code).toBe(0);
    expect(diagnostics[0].source).toBe('angular-cli');
    expect(diagnostics[0].messageText).toBe(
      "Non-relative import 'src/lib/helper' resolves to internal library file 'src/lib/helper.ts'.",
    );
    expect(diagnostics[0].relatedInformation?.[0]?.messageText).toContain(
      'Use a relative import path instead',
    );
    expect(diagnostics[0].file?.fileName).toBe(`${projectRoot}/src/public-api.ts`);
    expect(diagnostics[0].start).toBe(14);
    expect(diagnostics[0].length).toBe(`'src/lib/helper'`.length);
  });

  it('reports errors across import, type import, dynamic import, import(), require, and augmentations', async () => {
    await writeWorkspaceFiles({
      'projects/lib/src/lib/helper.ts': `export interface Helper { id: string; }\nexport const VALUE = 1;\n`,
      'projects/lib/src/public-api.ts': [
        `import { VALUE } from '@internal/helper';`,
        `import type { Helper } from '@internal/helper';`,
        `export type Alias = import('@internal/helper').Helper;`,
        `export const lazy = () => import('@internal/helper');`,
        `import req = require('@internal/helper');`,
        `declare module '@internal/helper' { export const extra: number; }`,
        `export { VALUE, type Helper, req };`,
      ].join('\n'),
    });

    const projectRoot = toPosixPath(join(tempRoot, 'projects/lib'));
    const diagnostics = runValidation(
      ['projects/lib/src/public-api.ts'],
      {
        module: ts.ModuleKind.Preserve,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        paths: { '@internal/*': [`${projectRoot}/src/lib/*`] },
      },
      'projects/lib',
      ['my-lib'],
    );

    expect(diagnostics.length).toBe(6);
  });

  it('reports an error for package.json # subpath imports resolving to internal files under bundler and nodenext', async () => {
    await writeWorkspaceFiles({
      'projects/lib/package.json': JSON.stringify({
        name: 'my-lib',
        exports: { '.': './src/public-api.ts' },
        imports: {
          '#src/*': './src/*.ts',
          '#cond': {
            import: './src/lib/esm.ts',
            default: './src/lib/fallback.ts',
          },
        },
      }),
      'projects/lib/src/lib/helper.ts': `export const HELPER = 'hi';\n`,
      'projects/lib/src/lib/esm.ts': `export const MODE = 'esm';\n`,
      'projects/lib/src/lib/fallback.ts': `export const MODE = 'fallback';\n`,
      'projects/lib/src/public-api.ts': [
        `export * from '#src/lib/helper';`,
        `export * from '#cond';`,
      ].join('\n'),
    });

    for (const moduleResolution of [
      ts.ModuleResolutionKind.Bundler,
      ts.ModuleResolutionKind.NodeNext,
    ]) {
      const diagnostics = runValidation(
        ['projects/lib/src/public-api.ts'],
        {
          module: ts.ModuleKind.Preserve,
          moduleResolution,
        },
        'projects/lib',
        ['my-lib', 'my-lib/package.json'],
      );

      expect(diagnostics.map((d) => d.messageText)).toEqual([
        "Non-relative import '#src/lib/helper' resolves to internal library file 'src/lib/helper.ts'.",
        "Non-relative import '#cond' resolves to internal library file 'src/lib/esm.ts'.",
      ]);
    }
  });

  it('reports an error when a paths alias targets an entry point under a non-canonical name', async () => {
    await writeWorkspaceFiles({
      'projects/lib/shared/src/public-api.ts': `export const SHARED = 1;\n`,
      'projects/lib/src/public-api.ts': `export * from 'alias-shared';\n`,
    });

    const projectRoot = toPosixPath(join(tempRoot, 'projects/lib'));
    const diagnostics = runValidation(
      ['projects/lib/src/public-api.ts'],
      {
        module: ts.ModuleKind.Preserve,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        paths: {
          'alias-shared': [`${projectRoot}/shared/src/public-api.ts`],
          'my-lib/shared': [`${projectRoot}/shared/src/public-api.ts`],
        },
      },
      'projects/lib',
      ['my-lib', 'my-lib/shared', 'my-lib/package.json'],
    );

    expect(diagnostics.length).toBe(1);
    expect(diagnostics[0].messageText).toContain("'alias-shared'");
  });

  it('allows relative imports, declared secondary entry points, external packages, and sibling workspace libraries', async () => {
    await writeWorkspaceFiles({
      'node_modules/ext-pkg/package.json': JSON.stringify({
        name: 'ext-pkg',
        main: './index.js',
        types: './index.d.ts',
      }),
      'node_modules/ext-pkg/index.d.ts': `export declare const EXT: string;\n`,
      'projects/other-lib/src/public-api.ts': `export const OTHER = 'other';\n`,
      'projects/lib/package.json': JSON.stringify({
        name: 'my-lib',
        exports: {
          '.': './src/public-api.ts',
          './shared': './shared/src/public-api.ts',
        },
        imports: {
          '#ext': 'ext-pkg',
        },
      }),
      'projects/lib/shared/src/public-api.ts': `export const SHARED = 'shared';\n`,
      'projects/lib/src/lib/helper.ts': `export const HELPER = 'helper';\n`,
      'projects/lib/src/public-api.ts': [
        `export * from './lib/helper';`,
        `export * from 'my-lib/shared';`,
        `export * from 'ext-pkg';`,
        `export * from '#ext';`,
        `export * from 'other-lib';`,
        `export * from 'missing-pkg';`,
      ].join('\n'),
    });

    const otherLibEntry = toPosixPath(join(tempRoot, 'projects/other-lib/src/public-api.ts'));
    const diagnostics = runValidation(
      ['projects/lib/src/public-api.ts'],
      {
        module: ts.ModuleKind.Preserve,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        paths: {
          'other-lib': [otherLibEntry],
        },
      },
      'projects/lib',
      ['my-lib', 'my-lib/shared', 'my-lib/package.json'],
    );

    expect(diagnostics).toEqual([]);
  });

  it('ignores non-relative imports inside sibling library source files outside projectRoot', async () => {
    await writeWorkspaceFiles({
      'projects/other-lib/src/internal.ts': `export const INTERNAL = 1;\n`,
      'projects/other-lib/src/public-api.ts': `export * from 'other-internal';\n`,
      'projects/lib/src/public-api.ts': `export * from 'other-lib';\n`,
    });

    const otherRoot = toPosixPath(join(tempRoot, 'projects/other-lib'));
    const diagnostics = runValidation(
      ['projects/lib/src/public-api.ts'],
      {
        module: ts.ModuleKind.Preserve,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        paths: {
          'other-lib': [`${otherRoot}/src/public-api.ts`],
          'other-internal': [`${otherRoot}/src/internal.ts`],
        },
      },
      'projects/lib',
      ['my-lib', 'my-lib/package.json'],
    );

    expect(diagnostics).toEqual([]);
  });

  it('ignores package imports nested under projectRoot/node_modules', async () => {
    await writeWorkspaceFiles({
      'projects/lib/node_modules/local-dep/package.json': JSON.stringify({
        name: 'local-dep',
        types: './index.d.ts',
      }),
      'projects/lib/node_modules/local-dep/index.d.ts': `export declare const DEP: number;\n`,
      'projects/lib/src/public-api.ts': `export * from 'local-dep';\n`,
    });

    const diagnostics = runValidation(
      ['projects/lib/src/public-api.ts'],
      {
        module: ts.ModuleKind.Preserve,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
      },
      'projects/lib',
      ['my-lib', 'my-lib/package.json'],
    );

    expect(diagnostics).toEqual([]);
  });
});
