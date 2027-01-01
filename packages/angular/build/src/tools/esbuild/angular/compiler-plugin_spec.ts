/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { type BuildOptions, build } from 'esbuild';
import assert from 'node:assert';
import { appendFile, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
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

  function bundle(fileReplacements: Record<string, string>, loader?: BuildOptions['loader']) {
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
      loader,
      outdir: join(root, 'out'),
      plugins: [plugin],
      logLevel: 'silent',
    });
  }

  it('applies file replacements to multiple workers in one on-demand transform', async () => {
    const original = join(root, 'environment.ts');
    const replacement = join(root, 'production.ts');
    await appendFile(join(root, 'main.ts'), "\nnew Worker(new URL('./other', import.meta.url));");
    await writeFile(join(root, 'other.ts'), "import './environment'; console.log('other worker');");
    await writeFile(original, "console.log('development');");
    await writeFile(replacement, "console.log('production');");

    // Use an equivalent path that differs from the one resolved by esbuild.
    const target =
      process.platform === 'win32'
        ? `${root.toLowerCase().replaceAll('\\', '/')}/ENVIRONMENT.ts`
        : `${root}/./environment.ts`;
    const { outputFiles } = await bundle({ [target]: replacement });
    const main = outputFiles.find((file) => basename(file.path) === 'main.js');
    const workers = outputFiles.filter((file) => basename(file.path).startsWith('worker-'));
    expect(workers).toHaveSize(2);
    expect(new Set(workers.map((worker) => worker.path))).toHaveSize(2);
    for (const worker of workers) {
      expect(worker.text).toContain('production');
      expect(worker.text).not.toContain('development');
      expect(main?.text).toContain(basename(worker.path));
    }
    expect(sourceFileCache.referencedFiles).toContain(replacement);
    expect(sourceFileCache.referencedFiles).not.toContain(original);
  });

  it('selects the worker loader from the replacement file extension', async () => {
    const original = join(root, 'environment.ts');
    const replacement = join(root, 'alternate.css');
    await writeFile(original, "console.log('development');");
    await writeFile(replacement, '.production { color: blue; }');

    const { outputFiles } = await bundle({ [original]: replacement });
    const css = outputFiles.find((file) => file.path.endsWith('.css'));
    assert(css, 'Expected a bundled stylesheet');
    expect(css.text).toContain('.production');
    expect(sourceFileCache.referencedFiles).toContain(replacement);
    expect(sourceFileCache.referencedFiles).not.toContain(original);
  });

  it('uses the longest matching loader extension for worker replacements', async () => {
    const original = join(root, 'payload.json');
    const replacement = join(root, 'payload.prod.raw.json');
    await writeFile(
      join(root, 'worker.ts'),
      "import data from './payload.json'; console.log(data);",
    );
    await writeFile(original, '"original"');
    await writeFile(replacement, 'plain text payload');

    const { outputFiles } = await bundle(
      { [original]: replacement },
      { '.json': 'json', '.raw.json': 'text' },
    );
    const worker = outputFiles.find((file) => basename(file.path).startsWith('worker-'));
    expect(worker?.text).toContain('plain text payload');
  });

  it('reports worker errors and preserves watch files during on-demand transforms', async () => {
    await writeFile(join(root, 'environment.ts'), 'export const value = ;');

    await expectAsync(bundle({})).toBeRejectedWithError(/environment\.ts/);
    expect(sourceFileCache.referencedFiles).toContain(join(root, 'dependency.ts'));
  });
});
