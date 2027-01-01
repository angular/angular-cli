/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { build } from 'esbuild';
import assert from 'node:assert';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { AngularHostOptions } from '../../angular/angular-host';
import { AngularCompilation } from '../../angular/compilation';
import { transformAngularCode } from '../../angular/transformers/transform';
import { createCompilerPlugin } from './compiler-plugin';
import type { ComponentStylesheetBundler } from './component-stylesheets';
import { SourceFileCache } from './source-file-cache';

describe('createCompilerPlugin', () => {
  let root: string;
  let sourceFileCache: SourceFileCache;

  class OnDemandCompilation extends AngularCompilation {
    #processWebWorker?: AngularHostOptions['processWebWorker'];

    override async initialize(_tsconfig: string, hostOptions: AngularHostOptions) {
      this.#processWebWorker = hostOptions.processWebWorker;

      return { compilerOptions: {}, referencedFiles: [] };
    }

    override async transformFile(filename: string, content: string) {
      return {
        contents: transformAngularCode(filename, content, {
          processWebWorker: this.#processWebWorker,
        }),
        watchFiles: [join(root, 'dependency.ts')],
      };
    }
  }

  beforeEach(async () => {
    const baseTmpDir = process.env['TEST_TMPDIR'];
    assert(baseTmpDir, 'TEST_TMPDIR is not set');
    root = await realpath(await mkdtemp(join(baseTmpDir, 'angular-cli-compiler-plugin-')));
    sourceFileCache = new SourceFileCache();
    await writeFile(join(root, 'main.ts'), "new Worker(new URL('./worker', import.meta.url));");
    await writeFile(join(root, 'worker.ts'), "import './environment';");
  });

  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });

  function bundle(fileReplacements?: Record<string, string>) {
    const plugin = createCompilerPlugin(
      {
        tsconfig: join(root, 'tsconfig.json'),
        sourcemap: false,
        incremental: false,
        fileReplacements,
        sourceFileCache,
      },
      new OnDemandCompilation(),
      jasmine.createSpyObj<ComponentStylesheetBundler>('ComponentStylesheetBundler', [
        'bundleFile',
      ]),
    );

    return build({
      entryPoints: [join(root, 'main.ts')],
      bundle: true,
      write: false,
      format: 'esm',
      outdir: join(root, 'out'),
      plugins: [plugin],
      logLevel: 'silent',
    });
  }

  it('bundles workers with file replacements during on-demand transforms', async () => {
    const original = join(root, 'environment.ts');
    const replacement = join(root, 'production.ts');
    await writeFile(original, "console.log('development');");
    await writeFile(replacement, "console.log('production');");

    const { outputFiles } = await bundle({ [original]: replacement });
    const worker = outputFiles.find((file) => basename(file.path).startsWith('worker-'));
    assert(worker, 'Expected a bundled worker');
    expect(worker.text).toContain('production');
    expect(worker.text).not.toContain('development');
    expect(outputFiles.find((file) => basename(file.path) === 'main.js')?.text).toContain(
      basename(worker.path),
    );
    expect(sourceFileCache.referencedFiles).toContain(replacement);
  });

  it('reports worker errors and preserves watch files during on-demand transforms', async () => {
    await writeFile(join(root, 'environment.ts'), 'export const value = ;');

    await expectAsync(bundle()).toBeRejectedWithError(/environment\.ts/);
    expect(sourceFileCache.referencedFiles).toContain(join(root, 'dependency.ts'));
  });
});
