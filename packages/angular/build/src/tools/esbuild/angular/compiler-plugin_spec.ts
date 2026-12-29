/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import esbuild, {
  type BuildOptions,
  type Message,
  type OnLoadResult,
  type PartialMessage,
} from 'esbuild';
import assert from 'node:assert';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { AngularHostOptions } from '../../angular/angular-host';
import {
  AngularCompilation,
  type AngularCompilationResult,
  type FileTransformResult,
} from '../../angular/compilation';
import type { BuildOutputFile } from '../bundler-files';
import { type AngularCompilationContext, PrimaryCompilationContext } from './compilation-state';
import { type CompilerPluginOptions, createCompilerPlugin } from './compiler-plugin';
import type {
  ComponentStylesheetBundler,
  ComponentStylesheetResult,
} from './component-stylesheets';
import { SourceFileCache } from './source-file-cache';

class MockTransformCompilation extends AngularCompilation {
  hostOptions: AngularHostOptions | undefined;
  readonly initializeSpy = jasmine.createSpy('initialize');
  readonly transformFileSpy = jasmine.createSpy('transformFile');
  readonly diagnoseFilesSpy = jasmine.createSpy('diagnoseFiles');
  readonly updateSpy = jasmine.createSpy('update');

  initializeImpl: (hostOptions: AngularHostOptions) => Promise<AngularCompilationResult> =
    async () => ({
      compilerOptions: { allowJs: false, _useTypeScriptTranspilation: false },
      referencedFiles: [],
    });

  transformFileImpl: (
    filename: string,
    content: string,
    hostOptions: AngularHostOptions | undefined,
  ) => Promise<FileTransformResult | null> = async (_filename, content) => ({ contents: content });

  diagnoseFilesImpl: () => Promise<{ errors?: PartialMessage[]; warnings?: PartialMessage[] }> =
    async () => ({});

  override async initialize(
    _tsconfig: string,
    hostOptions: AngularHostOptions,
  ): Promise<AngularCompilationResult> {
    this.hostOptions = hostOptions;
    this.initializeSpy(hostOptions);

    return this.initializeImpl(hostOptions);
  }

  override async transformFile(
    filename: string,
    content: string,
  ): Promise<FileTransformResult | null> {
    this.transformFileSpy(filename, content);

    return this.transformFileImpl(filename, content, this.hostOptions);
  }

  override async diagnoseFiles(): Promise<{
    errors?: PartialMessage[];
    warnings?: PartialMessage[];
  }> {
    this.diagnoseFilesSpy();

    return this.diagnoseFilesImpl();
  }

  override async update(files: Set<string>): Promise<void> {
    this.updateSpy(new Set(files));
  }
}

function createMessage(text: string): Message {
  return {
    id: '',
    pluginName: '',
    text,
    location: null,
    notes: [],
    detail: undefined,
  };
}

function createMockStylesheetBundler(
  overrides?: Partial<{
    bundleFile: (entry: string) => Promise<ComponentStylesheetResult>;
    bundleInline: (data: string, containingFile: string) => Promise<ComponentStylesheetResult>;
  }>,
): ComponentStylesheetBundler {
  const defaultResult: ComponentStylesheetResult = {
    contents: '',
    outputFiles: [],
    metafile: { inputs: {}, outputs: {} },
    platform: 'browser',
    initialFiles: new Map(),
    warnings: [],
    errors: undefined,
    referencedFiles: undefined,
    externalImports: new Set(),
  };

  return {
    bundleFile: jasmine
      .createSpy('bundleFile')
      .and.callFake(overrides?.bundleFile ?? (async () => defaultResult)),
    bundleInline: jasmine
      .createSpy('bundleInline')
      .and.callFake(overrides?.bundleInline ?? (async () => defaultResult)),
    invalidate: jasmine.createSpy('invalidate'),
  } as unknown as ComponentStylesheetBundler;
}

describe('createCompilerPlugin (transformFile lifecycle)', () => {
  let root: string;

  beforeEach(async () => {
    const baseTmpDir = process.env['TEST_TMPDIR'];
    assert(baseTmpDir, 'TEST_TMPDIR is not set');
    root = await realpath(await mkdtemp(join(baseTmpDir, 'angular-cli-compiler-plugin-')));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function writeFiles(files: Record<string, string>): Promise<void> {
    for (const [file, content] of Object.entries(files)) {
      const fullPath = join(root, file);
      await mkdir(dirname(fullPath), { recursive: true });
      await writeFile(fullPath, content);
    }
  }

  function createPluginOptions(
    sourceFileCache: SourceFileCache,
    overrides?: Partial<CompilerPluginOptions>,
  ): CompilerPluginOptions {
    return {
      sourcemap: false,
      tsconfig: join(root, 'tsconfig.json'),
      browserOnlyBuild: true,
      incremental: true,
      sourceFileCache,
      ...overrides,
    };
  }

  function createBuildOptions(
    entryPoint: string,
    plugin: esbuild.Plugin,
  ): BuildOptions & { write: false } {
    return {
      absWorkingDir: root,
      bundle: true,
      format: 'esm',
      write: false,
      logLevel: 'silent',
      entryPoints: [entryPoint],
      outdir: join(root, 'dist'),
      plugins: [plugin],
    };
  }

  it('runs diagnoseFiles in onEnd after onLoad transforms complete', async () => {
    const entry = join(root, 'src', 'main.ts');
    const order: string[] = [];
    await writeFiles({
      'src/main.ts': 'export const x = 1;\n',
    });

    const compilation = new MockTransformCompilation();
    compilation.transformFileImpl = async (_file, content) => {
      order.push('transformFile');

      return { contents: content };
    };
    compilation.diagnoseFilesImpl = async () => {
      order.push('diagnoseFiles');

      return {
        warnings: [{ text: 'NG8113: unused import', location: { file: entry } }],
      };
    };

    const sourceFileCache = new SourceFileCache();
    const result = await esbuild.build(
      createBuildOptions(
        entry,
        createCompilerPlugin(
          createPluginOptions(sourceFileCache),
          new PrimaryCompilationContext(compilation),
          createMockStylesheetBundler(),
        ),
      ),
    );

    expect(order).toEqual(['transformFile', 'diagnoseFiles']);
    expect(result.warnings).toEqual([jasmine.objectContaining({ text: 'NG8113: unused import' })]);
  });

  it('suppresses parse failure warnings when deferred diagnoseFiles reports an error for the file', async () => {
    const entry = join(root, 'src', 'main.ts');
    await writeFiles({
      'src/main.ts': `export const ok = 1;\n`,
    });

    const compilation = new MockTransformCompilation();
    compilation.transformFileImpl = async () => ({
      contents: `platformBrowserDynamic().bootstrapModule(App);\nconst broken = ;\n`,
    });
    compilation.diagnoseFilesImpl = async () => ({
      errors: [{ text: 'NG2001: template error', location: { file: entry } }],
    });

    let buildFailure: esbuild.BuildFailure | undefined;
    try {
      await esbuild.build(
        createBuildOptions(
          entry,
          createCompilerPlugin(
            createPluginOptions(new SourceFileCache()),
            new PrimaryCompilationContext(compilation),
            createMockStylesheetBundler(),
          ),
        ),
      );
    } catch (error) {
      buildFailure = error as esbuild.BuildFailure;
    }

    assert(buildFailure, 'Expected build to fail');
    expect(buildFailure.errors).toContain(
      jasmine.objectContaining({ text: 'NG2001: template error' }),
    );
    expect(buildFailure.warnings).toEqual([]);
  });

  it('does not call diagnoseFiles in onEnd when initialize fails', async () => {
    const entry = join(root, 'src', 'main.ts');
    await writeFiles({ 'src/main.ts': 'export const ok = 1;\n' });

    const compilation = new MockTransformCompilation();
    compilation.initializeImpl = async () => {
      throw new Error('init boom');
    };

    let buildFailure: esbuild.BuildFailure | undefined;
    try {
      await esbuild.build(
        createBuildOptions(
          entry,
          createCompilerPlugin(
            createPluginOptions(new SourceFileCache()),
            new PrimaryCompilationContext(compilation),
            createMockStylesheetBundler(),
          ),
        ),
      );
    } catch (error) {
      buildFailure = error as esbuild.BuildFailure;
    }

    assert(buildFailure, 'Expected build to fail');
    expect(compilation.diagnoseFilesSpy).not.toHaveBeenCalled();
  });

  it('caches transformFile strings in typeScriptFileCache and evicts modified or watched files on rebuild', async () => {
    const entry = join(root, 'src', 'main.ts');
    const template = join(root, 'src', 'main.html');
    await writeFiles({
      'src/main.ts': 'export const value = "initial";\n',
      'src/main.html': '<p>v1</p>',
    });

    let version = 1;
    const compilation = new MockTransformCompilation();
    compilation.transformFileImpl = async () => ({
      contents: `export const value = "v${version}";\n`,
      watchFiles: [template],
    });

    const sourceFileCache = new SourceFileCache();
    const ctx = await esbuild.context(
      createBuildOptions(
        entry,
        createCompilerPlugin(
          createPluginOptions(sourceFileCache),
          new PrimaryCompilationContext(compilation),
          createMockStylesheetBundler(),
        ),
      ),
    );

    try {
      // Initial build transforms and caches the string output.
      const first = await ctx.rebuild();
      expect(compilation.transformFileSpy).toHaveBeenCalledTimes(1);
      expect(sourceFileCache.typeScriptFileCache.get(entry)).toBe('export const value = "v1";\n');
      expect(first.outputFiles[0].text).toContain('"v1"');

      // Rebuild without invalidating the file reuses the cached string.
      version = 2;
      const cached = await ctx.rebuild();
      expect(compilation.transformFileSpy).toHaveBeenCalledTimes(1);
      expect(cached.outputFiles[0].text).toContain('"v1"');

      // Invalidating the watched template evicts `entry` from `typeScriptFileCache`.
      sourceFileCache.invalidate([template]);
      const rebuilt = await ctx.rebuild();
      expect(compilation.transformFileSpy).toHaveBeenCalledTimes(2);
      expect(rebuilt.outputFiles[0].text).toContain('"v2"');
    } finally {
      await ctx.dispose();
    }
  });

  it('returns watchFiles from onLoad to esbuild', async () => {
    const entry = join(root, 'src', 'main.ts');
    const template = join(root, 'src', 'main.html');
    await writeFiles({
      'src/main.ts': 'export const ok = 1;\n',
      'src/main.html': '<p>hi</p>',
    });

    const compilation = new MockTransformCompilation();
    compilation.transformFileImpl = async (_file, content) => ({
      contents: content,
      watchFiles: [template],
    });

    const plugin = createCompilerPlugin(
      createPluginOptions(new SourceFileCache()),
      new PrimaryCompilationContext(compilation),
      createMockStylesheetBundler(),
    );

    let capturedResult: OnLoadResult | null | undefined;
    const originalSetup = plugin.setup;
    plugin.setup = (build) => {
      const originalOnLoad = build.onLoad.bind(build);
      build.onLoad = (options, callback) =>
        originalOnLoad(options, async (args) => {
          const result = await callback(args);
          if (args.path === entry) {
            capturedResult = result;
          }

          return result;
        });

      return originalSetup(build);
    };

    await esbuild.build(createBuildOptions(entry, plugin));

    expect(capturedResult?.watchFiles).toEqual([template]);
  });

  it('supports transformFile on secondary contexts without clobbering primary referencedFiles', async () => {
    const browserEntry = join(root, 'src', 'main.ts');
    const serverEntry = join(root, 'src', 'main.server.ts');
    const serverTemplate = join(root, 'src', 'server.html');
    await writeFiles({
      'src/main.ts': `import { shared } from './shared';\nexport const browser = shared;\n`,
      'src/main.server.ts': `import { shared } from './shared';\nexport const server = shared;\n`,
      'src/shared.ts': `export const shared = 'shared-v1';\n`,
      'src/server.html': '<p>server-v1</p>',
    });

    const compilation = new MockTransformCompilation();
    compilation.initializeImpl = async () => ({
      compilerOptions: { allowJs: false, _useTypeScriptTranspilation: false },
      referencedFiles: [join(root, 'tsconfig.json'), browserEntry],
    });
    let serverVersion = 1;
    compilation.transformFileImpl = async (filename, content) => {
      if (filename === serverEntry) {
        return {
          contents: `import { shared } from './shared';\nexport const server = shared + '-s${serverVersion}';\n`,
          watchFiles: [serverTemplate],
        };
      }

      return { contents: content };
    };

    const sourceFileCache = new SourceFileCache();
    const primaryContext = new PrimaryCompilationContext(compilation);
    const secondaryContext = primaryContext.createSecondaryContext();

    const browserCtx = await esbuild.context(
      createBuildOptions(
        browserEntry,
        createCompilerPlugin(
          createPluginOptions(sourceFileCache),
          primaryContext,
          createMockStylesheetBundler(),
        ),
      ),
    );
    const serverCtx = await esbuild.context(
      createBuildOptions(
        serverEntry,
        createCompilerPlugin(
          createPluginOptions(sourceFileCache),
          secondaryContext,
          createMockStylesheetBundler(),
        ),
      ),
    );

    try {
      const [browserResult, serverResult] = await Promise.all([
        browserCtx.rebuild(),
        serverCtx.rebuild(),
      ]);

      expect(browserResult.outputFiles[0].text).toContain('shared-v1');
      expect(serverResult.outputFiles[0].text).toContain('shared-v1');
      expect(serverResult.outputFiles[0].text).toContain('-s1');

      // Primary's referencedFiles are preserved alongside secondary's watchFiles.
      expect(sourceFileCache.referencedFiles).toEqual(
        jasmine.arrayContaining([join(root, 'tsconfig.json'), browserEntry, serverTemplate]),
      );

      // Rebuilding after modifying secondary's watchFile evicts serverEntry and re-transforms it.
      serverVersion = 2;
      sourceFileCache.invalidate([serverTemplate]);
      await browserCtx.rebuild();
      const serverRebuild = await serverCtx.rebuild();
      expect(serverRebuild.outputFiles[0].text).toContain('-s2');
      expect(sourceFileCache.referencedFiles).toEqual(
        jasmine.arrayContaining([join(root, 'tsconfig.json'), browserEntry, serverTemplate]),
      );
    } finally {
      await Promise.all([browserCtx.dispose(), serverCtx.dispose()]);
    }
  });

  it('skips transformFile on secondary contexts when primary initialization fails', async () => {
    const browserEntry = join(root, 'src', 'main.ts');
    const serverEntry = join(root, 'src', 'main.server.ts');
    await writeFiles({
      'src/main.ts': 'export const a = 1;\n',
      'src/main.server.ts': 'export const b = 2;\n',
    });

    const compilation = new MockTransformCompilation();
    compilation.initializeImpl = async () => {
      throw new Error('primary init failed');
    };

    const sourceFileCache = new SourceFileCache();
    const primaryContext = new PrimaryCompilationContext(compilation);
    const secondaryContext = primaryContext.createSecondaryContext();

    const browserBuild = esbuild
      .build(
        createBuildOptions(
          browserEntry,
          createCompilerPlugin(
            createPluginOptions(sourceFileCache),
            primaryContext,
            createMockStylesheetBundler(),
          ),
        ),
      )
      .catch((error) => error);
    const serverBuild = esbuild.build(
      createBuildOptions(
        serverEntry,
        createCompilerPlugin(
          createPluginOptions(sourceFileCache),
          secondaryContext,
          createMockStylesheetBundler(),
        ),
      ),
    );

    await Promise.all([browserBuild, serverBuild]);

    expect(compilation.transformFileSpy).not.toHaveBeenCalled();
  });

  it('reports late transformStylesheet warnings and errors triggered during onLoad (primary and secondary)', async () => {
    const browserEntry = join(root, 'src', 'main.ts');
    const serverEntry = join(root, 'src', 'main.server.ts');
    const browserStyle = join(root, 'src', 'main.scss');
    const serverStyle = join(root, 'src', 'server.scss');
    await writeFiles({
      'src/main.ts': 'export const browser = 1;\n',
      'src/main.server.ts': 'export const server = 2;\n',
      'src/main.scss': 'bad',
      'src/server.scss': 'bad',
    });

    const stylesheetBundler = createMockStylesheetBundler({
      bundleFile: async (entry): Promise<ComponentStylesheetResult> =>
        entry === serverStyle
          ? {
              contents: '',
              warnings: [createMessage(`style warning for ${entry}`)],
              errors: [createMessage(`style error for ${entry}`)],
              referencedFiles: undefined,
            }
          : {
              contents: '',
              outputFiles: [],
              metafile: { inputs: {}, outputs: {} },
              platform: 'browser',
              initialFiles: new Map(),
              warnings: [createMessage(`style warning for ${entry}`)],
              errors: undefined,
              referencedFiles: undefined,
              externalImports: new Set(),
            },
    });

    const compilation = new MockTransformCompilation();
    compilation.transformFileImpl = async (filename, content, hostOptions) => {
      const styleFile = filename === serverEntry ? serverStyle : browserStyle;
      await hostOptions?.transformStylesheet('', filename, styleFile);

      return { contents: content };
    };

    const sourceFileCache = new SourceFileCache();
    const primaryContext = new PrimaryCompilationContext(compilation);
    const secondaryContext = primaryContext.createSecondaryContext();

    const browserCtx = await esbuild.context(
      createBuildOptions(
        browserEntry,
        createCompilerPlugin(
          createPluginOptions(sourceFileCache),
          primaryContext,
          stylesheetBundler,
        ),
      ),
    );
    const serverCtx = await esbuild.context(
      createBuildOptions(
        serverEntry,
        createCompilerPlugin(
          createPluginOptions(sourceFileCache),
          secondaryContext,
          stylesheetBundler,
        ),
      ),
    );

    try {
      // Run primary to completion first, then secondary sequentially (mirroring watch rebuilds).
      const browserResult = await browserCtx.rebuild();
      expect(browserResult.warnings).toEqual([
        jasmine.objectContaining({ text: `style warning for ${browserStyle}` }),
      ]);

      let serverFailure: esbuild.BuildFailure | undefined;
      try {
        await serverCtx.rebuild();
      } catch (error) {
        serverFailure = error as esbuild.BuildFailure;
      }

      assert(serverFailure, 'Expected secondary build to fail with late stylesheet error');
      expect(serverFailure.warnings).toEqual([
        jasmine.objectContaining({ text: `style warning for ${serverStyle}` }),
      ]);
      expect(serverFailure.errors).toEqual([
        jasmine.objectContaining({ text: `style error for ${serverStyle}` }),
      ]);
    } finally {
      await Promise.all([browserCtx.dispose(), serverCtx.dispose()]);
    }
  });

  describe('results of cached and shared transforms', () => {
    const contexts: esbuild.BuildContext[] = [];

    afterEach(async () => {
      await Promise.all(contexts.splice(0).map((context) => context.dispose()));
    });

    async function createContext(
      entry: string,
      context: AngularCompilationContext,
      sourceFileCache: SourceFileCache | undefined,
      stylesheetBundler = createMockStylesheetBundler(),
    ) {
      const plugin = createCompilerPlugin(
        { ...createPluginOptions(new SourceFileCache()), sourceFileCache },
        context,
        stylesheetBundler,
      );
      const buildContext = await esbuild.context({
        ...createBuildOptions(entry, plugin),
        metafile: true,
      });
      contexts.push(buildContext);

      return buildContext;
    }

    function captureFailure(build: Promise<unknown>): Promise<esbuild.BuildFailure> {
      return build.then(
        () => assert.fail('Expected build to fail'),
        (error) => error as esbuild.BuildFailure,
      );
    }

    function createStyleResult(
      overrides: Partial<Extract<ComponentStylesheetResult, { errors: undefined }>> = {},
    ): ComponentStylesheetResult {
      return {
        contents: '',
        outputFiles: [],
        metafile: { inputs: {}, outputs: {} },
        platform: 'browser',
        initialFiles: new Map(),
        warnings: [],
        errors: undefined,
        referencedFiles: undefined,
        externalImports: new Set(),
        ...overrides,
      } as ComponentStylesheetResult;
    }

    it('reports stylesheet diagnostics on unrelated rebuilds until the stylesheet is fixed', async () => {
      const entry = join(root, 'src', 'main.ts');
      const other = join(root, 'src', 'other.ts');
      const style = join(root, 'src', 'main.scss');
      await writeFiles({
        'src/main.ts': `import './other';\nexport const a = 1;\n`,
        'src/other.ts': `console.log('other');\n`,
        'src/main.scss': 'bad',
      });

      let broken = true;
      const stylesheetBundler = createMockStylesheetBundler({
        bundleFile: async () =>
          broken
            ? {
                contents: '',
                warnings: [createMessage('style warning')],
                errors: [createMessage('style error')],
                referencedFiles: undefined,
              }
            : createStyleResult(),
      });
      const compilation = new MockTransformCompilation();
      compilation.transformFileImpl = async (filename, content, hostOptions) => {
        if (filename === entry) {
          await hostOptions?.transformStylesheet('', filename, style);
        }

        return { contents: content };
      };
      const sourceFileCache = new SourceFileCache();
      const context = await createContext(
        entry,
        new PrimaryCompilationContext(compilation),
        sourceFileCache,
        stylesheetBundler,
      );

      await captureFailure(context.rebuild());

      sourceFileCache.invalidate([other]);
      const failure = await captureFailure(context.rebuild());
      expect(failure.errors.map(({ text }) => text)).toEqual(['style error']);
      expect(failure.warnings.map(({ text }) => text)).toEqual(['style warning']);
      expect(sourceFileCache.referencedFiles).toContain(style);

      broken = false;
      sourceFileCache.invalidate([style]);
      const fixed = await context.rebuild();
      expect(fixed.warnings).toEqual([]);
    });

    it('stops reporting diagnostics for files that are no longer loaded', async () => {
      const entry = join(root, 'src', 'main.ts');
      const other = join(root, 'src', 'other.ts');
      await writeFiles({
        'src/main.ts': `import './other';\n`,
        'src/other.ts': `console.log('other');\n`,
      });

      const stylesheetBundler = createMockStylesheetBundler({
        bundleInline: async () => ({
          contents: '',
          warnings: [],
          errors: [createMessage('style error')],
          referencedFiles: undefined,
        }),
      });
      const compilation = new MockTransformCompilation();
      compilation.transformFileImpl = async (filename, content, hostOptions) => {
        if (filename === other) {
          await hostOptions?.transformStylesheet('bad', filename, undefined, 0, 'Other');
        }

        return { contents: content };
      };
      const sourceFileCache = new SourceFileCache();
      const context = await createContext(
        entry,
        new PrimaryCompilationContext(compilation),
        sourceFileCache,
        stylesheetBundler,
      );
      await captureFailure(context.rebuild());

      await writeFiles({ 'src/main.ts': `console.log('main');\n` });
      sourceFileCache.invalidate([entry]);
      await expectAsync(context.rebuild()).toBeResolved();
    });

    it('emits a shared worker once from the primary build when a secondary transforms it first', async () => {
      const browserEntry = join(root, 'src', 'main.ts');
      const serverEntry = join(root, 'src', 'main.server.ts');
      const shared = join(root, 'src', 'shared.ts');
      const worker = join(root, 'src', 'worker.ts');
      await writeFiles({
        'src/main.ts': `import './shared';\n`,
        'src/main.server.ts': `import './shared';\n`,
        'src/shared.ts': `new Worker(new URL('./worker', import.meta.url), { type: 'module' });\n`,
        'src/worker.ts': `console.log('worker-v1');\n`,
      });

      const sourceFileCache = new SourceFileCache();
      const compilation = new MockTransformCompilation();
      compilation.transformFileImpl = async (filename, content) => {
        // Hold the browser build until the server build has transformed the shared file
        while (filename === browserEntry && !sourceFileCache.typeScriptFileCache.has(shared)) {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }

        return { contents: content };
      };
      const primary = new PrimaryCompilationContext(compilation);
      const browser = await createContext(browserEntry, primary, sourceFileCache);
      const server = await createContext(
        serverEntry,
        primary.createSecondaryContext(),
        sourceFileCache,
      );

      const findWorkers = (result: esbuild.BuildResult) =>
        (result.outputFiles ?? []).filter(({ path }) => basename(path).startsWith('worker-'));

      const [browserResult, serverResult] = await Promise.all([
        browser.rebuild(),
        server.rebuild(),
      ]);
      expect(findWorkers(browserResult).length).toBe(1);
      expect(findWorkers(serverResult).length).toBe(0);
      expect(
        compilation.transformFileSpy.calls.allArgs().filter(([file]) => file === shared).length,
      ).toBe(1);

      await writeFiles({ 'src/worker.ts': `console.log('worker-v2');\n` });
      sourceFileCache.invalidate([worker]);
      const rebuilt = findWorkers(await browser.rebuild());
      expect(rebuilt.length).toBe(1);
      expect(rebuilt[0].text).toContain('worker-v2');
      expect(findWorkers(await server.rebuild()).length).toBe(0);
    });

    it('emits stylesheet output for components only used by a secondary build', async () => {
      const browserEntry = join(root, 'src', 'main.ts');
      const serverEntry = join(root, 'src', 'main.server.ts');
      const style = join(root, 'src', 'server.scss');
      const asset = join(root, 'dist', 'image.png');
      await writeFiles({
        'src/main.ts': 'export const browser = 1;\n',
        'src/main.server.ts': 'export const server = 2;\n',
        'src/server.scss': '',
      });

      const stylesheetBundler = createMockStylesheetBundler({
        bundleFile: async () =>
          createStyleResult({
            outputFiles: [
              { path: asset, contents: new Uint8Array(), hash: '', text: '' },
            ] as unknown as BuildOutputFile[],
            metafile: {
              inputs: { 'src/server.scss': { bytes: 0, imports: [] } },
              outputs: {},
            },
          }),
      });
      const compilation = new MockTransformCompilation();
      compilation.transformFileImpl = async (filename, content, hostOptions) => {
        if (filename === serverEntry) {
          await hostOptions?.transformStylesheet('', filename, style);
        }

        return { contents: content };
      };
      const sourceFileCache = new SourceFileCache();
      const primary = new PrimaryCompilationContext(compilation);
      const browser = await createContext(
        browserEntry,
        primary,
        sourceFileCache,
        stylesheetBundler,
      );
      const server = await createContext(
        serverEntry,
        primary.createSecondaryContext(),
        sourceFileCache,
        stylesheetBundler,
      );

      // The second build uses cached transforms
      for (let i = 0; i < 2; i++) {
        const browserResult = await browser.rebuild();
        const serverResult = await server.rebuild();
        expect(browserResult.outputFiles.map(({ path }) => path)).not.toContain(asset);
        expect(serverResult.outputFiles.map(({ path }) => path)).toContain(asset);
        expect(serverResult.metafile.inputs['src/server.scss']).toBeDefined();
      }
    });

    it('does not reuse transforms between builds without a source file cache', async () => {
      const entry = join(root, 'src', 'main.ts');
      await writeFiles({ 'src/main.ts': `console.log('v1');\n` });
      const context = await createContext(
        entry,
        new PrimaryCompilationContext(new MockTransformCompilation()),
        undefined,
      );
      expect((await context.rebuild()).outputFiles[0].text).toContain('v1');

      await writeFiles({ 'src/main.ts': `console.log('v2');\n` });
      expect((await context.rebuild()).outputFiles[0].text).toContain('v2');
    });

    it('continues to watch dependencies when a transform fails', async () => {
      const entry = join(root, 'src', 'main.ts');
      const template = join(root, 'src', 'main.html');
      await writeFiles({ 'src/main.ts': `console.log('main');\n`, 'src/main.html': '' });

      let broken = false;
      const compilation = new MockTransformCompilation();
      compilation.transformFileImpl = async (_filename, content) => {
        if (broken) {
          throw new Error('invalid template');
        }

        return { contents: content, watchFiles: [template] };
      };
      const sourceFileCache = new SourceFileCache();
      const context = await createContext(
        entry,
        new PrimaryCompilationContext(compilation),
        sourceFileCache,
      );
      await context.rebuild();

      broken = true;
      sourceFileCache.invalidate([template]);
      await captureFailure(context.rebuild());
      expect(sourceFileCache.referencedFiles).toContain(template);

      broken = false;
      expect(sourceFileCache.invalidate([template])).toBeTrue();
      await expectAsync(context.rebuild()).toBeResolved();
    });

    it('keeps the compilation open for secondary builds that finish after the primary', async () => {
      const browserEntry = join(root, 'src', 'main.ts');
      const serverEntry = join(root, 'src', 'main.server.ts');
      const late = join(root, 'src', 'late.ts');
      await writeFiles({
        'src/main.ts': 'export const browser = 1;\n',
        'src/main.server.ts': `import './late';\n`,
        'src/late.ts': `console.log('late');\n`,
      });

      let closed = false;
      let browserFinished!: () => void;
      const browserDone = new Promise<void>((resolve) => (browserFinished = resolve));
      const compilation = new MockTransformCompilation();
      compilation.close = async () => {
        closed = true;
      };
      compilation.transformFileImpl = async (filename, content) => {
        if (filename === serverEntry) {
          await browserDone;
          // Allow the dispose callbacks of the browser build to execute
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        if (filename === late) {
          expect(closed).toBeFalse();
        }

        return { contents: content };
      };
      const sourceFileCache = new SourceFileCache();
      const primary = new PrimaryCompilationContext(compilation);
      const build = (entry: string, context: AngularCompilationContext) =>
        esbuild.build(
          createBuildOptions(
            entry,
            createCompilerPlugin(
              createPluginOptions(sourceFileCache),
              context,
              createMockStylesheetBundler(),
            ),
          ),
        );

      const [, serverResult] = await Promise.all([
        build(browserEntry, primary).finally(browserFinished),
        build(serverEntry, primary.createSecondaryContext()),
      ]);
      expect(serverResult.outputFiles[0].text).toContain('late');

      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(closed).toBeTrue();
    });
  });
});
