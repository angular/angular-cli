/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type { Metafile } from 'esbuild';
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  BuildOutputFileType,
  InitialFileRecord,
  createOutputFile,
} from '../../tools/esbuild/bundler-files';
import { generateAngularServerAppManifest } from '../../utils/server-rendering/manifest';
import { generateIndexHtml } from './index-html-generator';
import { NormalizedApplicationBuildOptions } from './options';

describe('generateIndexHtml', () => {
  let tempDir: string;

  beforeEach(async () => {
    const baseTmpDir = process.env['TEST_TMPDIR'];
    assert(baseTmpDir, 'TEST_TMPDIR is not set');
    tempDir = await mkdtemp(join(baseTmpDir, 'index-html-generator-spec-'));
    await writeFile(
      join(tempDir, 'index.html'),
      '<html><head><base href="/"></head><body><app-root></app-root></body></html>',
    );
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  function createOptions(
    subresourceIntegrity: boolean,
    preloadInitial = true,
    publicPath?: string,
  ): NormalizedApplicationBuildOptions {
    return {
      indexHtmlOptions: {
        input: join(tempDir, 'index.html'),
        insertionOrder: [['main.js', true]],
        preloadInitial,
      },
      subresourceIntegrity,
      publicPath,
      baseHref: '/',
      security: {},
    } as unknown as NormalizedApplicationBuildOptions;
  }

  interface EvaluatedManifest {
    locale?: string;
    entryPointToBrowserMapping?: Record<string, string[]>;
    browserChunkIntegrity?: Record<string, string>;
  }

  function evaluateManifest(manifestContent: string): EvaluatedManifest {
    return new Function(manifestContent.replace('export default', 'return'))();
  }

  it('should add integrity metadata for every initial chunk when there are more than the module preload limit', async () => {
    const chunkCount = 15;
    const chunks = Array.from({ length: chunkCount }, (_, i) => `chunk-${i}.js`);
    const initialFiles = new Map<string, InitialFileRecord>([
      ['main.js', { entrypoint: true, name: 'main', type: 'script', serverFile: false, depth: 0 }],
      ...chunks.map(
        (chunk, i) =>
          [chunk, { entrypoint: false, type: 'script', serverFile: false, depth: i + 1 }] as [
            string,
            InitialFileRecord,
          ],
      ),
    ]);
    const outputFiles = ['main.js', ...chunks].map((path) =>
      createOutputFile(path, `console.log(${JSON.stringify(path)});`, BuildOutputFileType.Browser),
    );

    const { csrContent, errors } = await generateIndexHtml(
      initialFiles,
      outputFiles,
      createOptions(true),
    );
    expect(errors).toHaveSize(0);

    for (const chunk of chunks.slice(0, 10)) {
      expect(csrContent).toContain(`<link rel="modulepreload" href="${chunk}" integrity="sha384`);
      expect(csrContent).not.toContain(`./${chunk}`);
    }

    for (const chunk of chunks.slice(10)) {
      expect(csrContent).toContain(`./${chunk}`);
      expect(csrContent).not.toContain(`<link rel="modulepreload" href="${chunk}"`);
    }
  });

  it('should add integrity metadata for initial chunks when module preloads are disabled', async () => {
    const initialFiles = new Map<string, InitialFileRecord>([
      ['main.js', { entrypoint: true, name: 'main', type: 'script', serverFile: false, depth: 0 }],
      ['chunk-a.js', { entrypoint: false, type: 'script', serverFile: false, depth: 1 }],
    ]);
    const outputFiles = ['main.js', 'chunk-a.js'].map((path) =>
      createOutputFile(path, `console.log(${JSON.stringify(path)});`, BuildOutputFileType.Browser),
    );
    const options = createOptions(true, false);

    const { csrContent, errors } = await generateIndexHtml(initialFiles, outputFiles, options);
    expect(errors).toHaveSize(0);

    expect(csrContent).toContain(`"./${outputFiles[1].path}":`);
    expect(csrContent).not.toContain(`"./${outputFiles[0].path}":`);
    expect(csrContent).not.toContain('rel="modulepreload"');
  });

  it('should emit the same integrity value in the import map and the server manifest', async () => {
    const initialFiles = new Map<string, InitialFileRecord>([
      ['main.js', { entrypoint: true, name: 'main', type: 'script', serverFile: false, depth: 0 }],
    ]);
    const chunkContent = 'console.log("lazy");';
    const outputFiles = [
      createOutputFile('main.js', 'console.log("main");', BuildOutputFileType.Browser),
      createOutputFile('chunk-lazy.js', chunkContent, BuildOutputFileType.Browser),
    ];

    const { csrContent, errors, chunksIntegrity, browserChunkIntegrity } = await generateIndexHtml(
      initialFiles,
      outputFiles,
      createOptions(true),
    );
    expect(errors).toHaveSize(0);

    const importMapMatch = /<script type="importmap">([^<]+)<\/script>/.exec(csrContent);
    assert(importMapMatch, 'importmap script tag missing');
    const importMapIntegrity = JSON.parse(importMapMatch[1]).integrity as Record<string, string>;
    const expectedIntegrity = `sha384-${createHash('sha384').update(chunkContent).digest('base64')}`;
    expect(importMapIntegrity['./chunk-lazy.js']).toBe(expectedIntegrity);
    expect(chunksIntegrity?.get('chunk-lazy.js')).toBe(expectedIntegrity);
    expect(browserChunkIntegrity?.get('chunk-lazy.js')).toBe(expectedIntegrity);

    const metafile = {
      inputs: {},
      outputs: {
        'chunk-lazy.js': {
          entryPoint: 'src/app/lazy.ts',
          exports: ['default'],
          imports: [],
          inputs: {},
          bytes: 0,
          format: 'esm',
        },
      },
    } as unknown as Metafile;
    const { manifestContent } = await generateAngularServerAppManifest(
      new Map(),
      [],
      false,
      undefined,
      undefined,
      '/',
      new Set(),
      metafile,
      undefined,
      browserChunkIntegrity,
    );
    const manifest = evaluateManifest(manifestContent);

    expect(manifest.browserChunkIntegrity?.['chunk-lazy.js']).toBe(
      importMapIntegrity['./chunk-lazy.js'],
    );
  });

  it('should match integrity keys in the import map and server manifest when publicPath is configured', async () => {
    const initialFiles = new Map<string, InitialFileRecord>([
      ['main.js', { entrypoint: true, name: 'main', type: 'script', serverFile: false, depth: 0 }],
    ]);
    const chunkContent = 'console.log("lazy");';
    const outputFiles = [
      createOutputFile('main.js', 'console.log("main");', BuildOutputFileType.Browser),
      createOutputFile('chunk-lazy.js', chunkContent, BuildOutputFileType.Browser),
    ];

    const { csrContent, errors, chunksIntegrity, browserChunkIntegrity } = await generateIndexHtml(
      initialFiles,
      outputFiles,
      createOptions(true, true, '/base/'),
    );
    expect(errors).toHaveSize(0);

    const importMapMatch = /<script type="importmap">([^<]+)<\/script>/.exec(csrContent);
    assert(importMapMatch, 'importmap script tag missing');
    const importMapIntegrity = JSON.parse(importMapMatch[1]).integrity as Record<string, string>;
    const expectedIntegrity = `sha384-${createHash('sha384').update(chunkContent).digest('base64')}`;
    expect(importMapIntegrity['/base/chunk-lazy.js']).toBe(expectedIntegrity);
    expect(chunksIntegrity?.get('chunk-lazy.js')).toBe(expectedIntegrity);
    expect(browserChunkIntegrity?.get('chunk-lazy.js')).toBe(expectedIntegrity);

    const metafile = {
      inputs: {},
      outputs: {
        'chunk-lazy.js': {
          entryPoint: 'src/app/lazy.ts',
          exports: ['default'],
          imports: [],
          inputs: {},
          bytes: 0,
          format: 'esm',
        },
      },
    } as unknown as Metafile;
    const { manifestContent } = await generateAngularServerAppManifest(
      new Map(),
      [],
      false,
      undefined,
      undefined,
      '/',
      new Set(),
      metafile,
      '/base/',
      browserChunkIntegrity,
    );
    const manifest = evaluateManifest(manifestContent);

    expect(manifest.browserChunkIntegrity?.['/base/chunk-lazy.js']).toBe(
      importMapIntegrity['/base/chunk-lazy.js'],
    );
  });

  it('should include entry and hinted chunks in browserChunkIntegrity for preload lookups', async () => {
    const mainContent = 'console.log("main");';
    const hintedContent = 'console.log("hinted");';
    const initialFiles = new Map<string, InitialFileRecord>([
      ['main.js', { entrypoint: true, name: 'main', type: 'script', serverFile: false, depth: 0 }],
      ['chunk-hinted.js', { entrypoint: false, type: 'script', serverFile: false, depth: 1 }],
    ]);
    const outputFiles = [
      createOutputFile('main.js', mainContent, BuildOutputFileType.Browser),
      createOutputFile('chunk-hinted.js', hintedContent, BuildOutputFileType.Browser),
    ];

    const { csrContent, errors, chunksIntegrity, browserChunkIntegrity } = await generateIndexHtml(
      initialFiles,
      outputFiles,
      createOptions(true, true, '/base/'),
    );
    expect(errors).toHaveSize(0);

    const expectedMainIntegrity = `sha384-${createHash('sha384').update(mainContent).digest('base64')}`;
    const expectedHintedIntegrity = `sha384-${createHash('sha384').update(hintedContent).digest('base64')}`;
    expect(csrContent).toContain(
      `<link rel="modulepreload" href="/base/chunk-hinted.js" integrity="${expectedHintedIntegrity}">`,
    );
    expect(chunksIntegrity?.has('main.js')).toBeFalse();
    expect(chunksIntegrity?.has('chunk-hinted.js')).toBeFalse();
    expect(browserChunkIntegrity?.get('main.js')).toBe(expectedMainIntegrity);
    expect(browserChunkIntegrity?.get('chunk-hinted.js')).toBe(expectedHintedIntegrity);

    const metafile = {
      inputs: {},
      outputs: {
        'main.js': {
          entryPoint: 'src/app/lazy-main.ts',
          exports: ['default'],
          imports: [],
          inputs: {},
          bytes: 0,
          format: 'esm',
        },
        'chunk-hinted.js': {
          entryPoint: 'src/app/lazy-hinted.ts',
          exports: ['default'],
          imports: [],
          inputs: {},
          bytes: 0,
          format: 'esm',
        },
      },
    } as unknown as Metafile;
    const { manifestContent } = await generateAngularServerAppManifest(
      new Map(),
      [],
      false,
      undefined,
      undefined,
      '/',
      new Set(initialFiles.keys()),
      metafile,
      '/base/',
      browserChunkIntegrity,
    );
    const manifest = evaluateManifest(manifestContent);
    const mappedUrls = Object.values(manifest.entryPointToBrowserMapping ?? {}).flat();

    expect(mappedUrls).toEqual(
      jasmine.arrayWithExactContents(['/base/main.js', '/base/chunk-hinted.js']),
    );
    expect(manifest.browserChunkIntegrity?.['/base/main.js']).toBe(expectedMainIntegrity);
    expect(manifest.browserChunkIntegrity?.['/base/chunk-hinted.js']).toBe(expectedHintedIntegrity);
  });

  it('should emit locale-specific integrity values for the same preload URL', async () => {
    const initialFiles = new Map<string, InitialFileRecord>([
      ['main.js', { entrypoint: true, name: 'main', type: 'script', serverFile: false, depth: 0 }],
    ]);
    const metafile = {
      inputs: {},
      outputs: {
        'chunk-lazy.js': {
          entryPoint: 'src/app/lazy.ts',
          exports: ['default'],
          imports: [],
          inputs: {},
          bytes: 0,
          format: 'esm',
        },
      },
    } as unknown as Metafile;

    async function generateForLocale(
      locale: string,
      chunkContent: string,
    ): Promise<EvaluatedManifest> {
      const outputFiles = [
        createOutputFile('main.js', 'console.log("main");', BuildOutputFileType.Browser),
        createOutputFile('chunk-lazy.js', chunkContent, BuildOutputFileType.Browser),
      ];
      const { errors, browserChunkIntegrity } = await generateIndexHtml(
        initialFiles,
        outputFiles,
        createOptions(true),
      );
      expect(errors).toHaveSize(0);

      const { manifestContent } = await generateAngularServerAppManifest(
        new Map(),
        [],
        false,
        undefined,
        locale,
        '/',
        new Set(),
        metafile,
        undefined,
        browserChunkIntegrity,
      );

      return evaluateManifest(manifestContent);
    }

    const enContent = 'console.log("hello");';
    const frContent = 'console.log("bonjour");';
    const enManifest = await generateForLocale('en', enContent);
    const frManifest = await generateForLocale('fr', frContent);

    expect(enManifest.browserChunkIntegrity?.['chunk-lazy.js']).toBe(
      `sha384-${createHash('sha384').update(enContent).digest('base64')}`,
    );
    expect(frManifest.browserChunkIntegrity?.['chunk-lazy.js']).toBe(
      `sha384-${createHash('sha384').update(frContent).digest('base64')}`,
    );
    expect(enManifest.browserChunkIntegrity?.['chunk-lazy.js']).not.toBe(
      frManifest.browserChunkIntegrity?.['chunk-lazy.js'],
    );
  });
});
