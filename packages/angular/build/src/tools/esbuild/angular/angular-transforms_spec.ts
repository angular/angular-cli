/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type {
  BuildOptions,
  BuildResult,
  Message,
  OutputFile,
  PartialMessage,
  PluginBuild,
  ResolveResult,
} from 'esbuild';
import { dirname, join, normalize, resolve } from 'node:path';
import { toPosixPath } from '../../../utils/path';
import {
  type AdditionalBuildResult,
  type AngularCodeTransformConfig,
  AngularCodeTransforms,
  filterUnsuppressedParseWarnings,
} from './angular-transforms';
import { FileReferenceTracker } from './file-reference-tracker';

type MockBuildResult = BuildResult<{ write: false; metafile: true }>;

function createMessage(text: string, file?: string): Message {
  return {
    id: '',
    pluginName: '',
    text,
    location: file
      ? {
          file,
          namespace: 'file',
          line: 1,
          column: 0,
          length: 0,
          lineText: '',
          suggestion: '',
        }
      : null,
    notes: [],
    detail: undefined,
  };
}

function createBuildResult(overrides: Partial<MockBuildResult> = {}): MockBuildResult {
  return {
    errors: [],
    warnings: [],
    outputFiles: [],
    metafile: { inputs: {}, outputs: {} },
    mangleCache: undefined,
    ...overrides,
  };
}

function createOutputFile(filePath: string, text = ''): OutputFile {
  const contents = Buffer.from(text, 'utf-8');

  return {
    path: filePath,
    contents,
    hash: 'ABCD1234',
    text,
  };
}

function createDeferred<T>() {
  let resolvePromise!: (value: T | PromiseLike<T>) => void;
  let rejectPromise!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolvePromise = res;
    rejectPromise = rej;
  });

  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

const workspaceRoot = resolve('/project');

describe('AngularCodeTransforms', () => {
  const outdir = join(workspaceRoot, 'dist', 'browser');

  function setup(overrides?: {
    initialOptions?: BuildOptions;
    sourcemap?: boolean | 'external';
    jit?: boolean;
    browserOnlyBuild?: boolean;
    resolveImpl?: PluginBuild['resolve'];
    buildImpl?: (options: BuildOptions) => Promise<MockBuildResult>;
  }) {
    const resolveSpy = jasmine.createSpy<PluginBuild['resolve']>('resolve').and.callFake(
      overrides?.resolveImpl ??
        (async (): Promise<ResolveResult> => ({
          errors: [],
          warnings: [],
          path: join(workspaceRoot, 'src', 'app', 'home.ts'),
          external: false,
          sideEffects: false,
          namespace: 'file',
          suffix: '',
          pluginData: undefined,
        })),
    );
    const buildSpy = jasmine
      .createSpy<(options: BuildOptions) => Promise<MockBuildResult>>('build')
      .and.callFake(
        overrides?.buildImpl ??
          (async () =>
            createBuildResult({
              outputFiles: [createOutputFile(join(outdir, 'worker-ABCD1234.js'))],
              metafile: {
                inputs: {
                  'src/app/worker.ts': { bytes: 10, imports: [] },
                },
                outputs: {},
              },
            })),
      );

    const build = {
      initialOptions: overrides?.initialOptions ?? {
        absWorkingDir: workspaceRoot,
        outdir,
        plugins: [{ name: 'angular-compiler', setup: () => {} }],
        supported: { 'async-await': false },
      },
      resolve: resolveSpy,
      esbuild: { build: buildSpy },
    } as unknown as PluginBuild;

    const additionalResults = new Map<string, AdditionalBuildResult>();
    const referencedFileTracker = new FileReferenceTracker();
    const onWarnings = jasmine.createSpy<(warnings: PartialMessage[]) => void>('onWarnings');

    const config: AngularCodeTransformConfig = {
      build,
      sourcemap: overrides?.sourcemap ?? false,
      jit: overrides?.jit,
      browserOnlyBuild: overrides?.browserOnlyBuild,
      additionalResults,
      referencedFileTracker,
    };

    const transforms = new AngularCodeTransforms(config);

    return {
      transforms,
      resolveSpy,
      buildSpy,
      additionalResults,
      referencedFileTracker,
      onWarnings,
    };
  }

  describe('createOptions', () => {
    it('configures replaceBootstrap, sourcemap, isJavaScript, and lazyRoutes flags', () => {
      const aot = setup({ sourcemap: true, jit: false, browserOnlyBuild: false });
      const aotOptions = aot.transforms.createOptions(false, aot.onWarnings);
      expect(aotOptions.isJavaScript).toBeFalse();
      expect(aotOptions.sourcemap).toBeTrue();
      expect(aotOptions.replaceBootstrap).toBeTrue();
      expect(aotOptions.lazyRoutes?.basePath).toBe(toPosixPath(workspaceRoot));
      expect(aotOptions.processWebWorker).toBeDefined();

      const jitBrowserOnly = setup({ sourcemap: 'external', jit: true, browserOnlyBuild: true });
      const jitOptions = jitBrowserOnly.transforms.createOptions(true, jitBrowserOnly.onWarnings);
      expect(jitOptions.isJavaScript).toBeTrue();
      expect(jitOptions.sourcemap).toBeTrue();
      expect(jitOptions.replaceBootstrap).toBeFalse();
      expect(jitOptions.lazyRoutes).toBeUndefined();

      const noMap = setup({ sourcemap: false });
      expect(noMap.transforms.createOptions(false, noMap.onWarnings).sourcemap).toBeFalse();
    });

    it('falls back to process.cwd() when absWorkingDir is not set', () => {
      const { transforms, onWarnings } = setup({ initialOptions: {} });
      const options = transforms.createOptions(false, onWarnings);

      expect(options.lazyRoutes?.basePath).toBe(toPosixPath(process.cwd()));
    });

    it('forwards the parse failure callback', () => {
      const { transforms, onWarnings } = setup();
      const onParseFailure = jasmine.createSpy<(warning: PartialMessage) => void>('onParseFailure');
      const options = transforms.createOptions(false, onWarnings, onParseFailure);

      expect(options.onParseFailure).toBe(onParseFailure);
    });
  });

  describe('lazyRoutes.resolveModule', () => {
    it('forwards dynamic-import resolution options and returns a POSIX path', async () => {
      const resolvedPath = join(workspaceRoot, 'src', 'app', 'feature.ts');
      const containingFile = join(workspaceRoot, 'src', 'app', 'routes.ts');
      const { transforms, resolveSpy, onWarnings } = setup({
        resolveImpl: async () => ({
          errors: [],
          warnings: [],
          path: resolvedPath,
          external: false,
          sideEffects: false,
          namespace: 'file',
          suffix: '',
          pluginData: undefined,
        }),
      });

      const result = await transforms
        .createOptions(false, onWarnings)
        .lazyRoutes?.resolveModule('./feature', containingFile);

      expect(result).toBe(toPosixPath(resolvedPath));
      expect(resolveSpy).toHaveBeenCalledOnceWith('./feature', {
        kind: 'dynamic-import',
        importer: containingFile,
        resolveDir: dirname(containingFile),
      });
    });

    it('returns undefined for errors, externals, non-file namespaces, or empty paths', async () => {
      const baseResult: ResolveResult = {
        errors: [],
        warnings: [],
        path: join(workspaceRoot, 'src', 'app', 'home.ts'),
        external: false,
        sideEffects: false,
        namespace: 'file',
        suffix: '',
        pluginData: undefined,
      };
      const cases: Partial<ResolveResult>[] = [
        { errors: [{ text: 'Could not resolve' } as ResolveResult['errors'][number]] },
        { external: true },
        { namespace: 'angular:virtual' },
        { path: '' },
      ];

      const containingFile = join(workspaceRoot, 'src', 'app', 'routes.ts');
      for (const overrides of cases) {
        const { transforms, onWarnings } = setup({
          resolveImpl: async () => ({ ...baseResult, ...overrides }),
        });

        const result = await transforms
          .createOptions(false, onWarnings)
          .lazyRoutes?.resolveModule('./missing', containingFile);
        expect(result).toBeUndefined();
      }
    });
  });

  describe('processWebWorker', () => {
    it('bundles the worker with isolated browser options and records outputs and references', async () => {
      const importer = join(workspaceRoot, 'src', 'app', 'app.component.ts');
      const workerOutput = createOutputFile(join(outdir, 'sub', 'worker-ABCD1234.mjs'));
      const warning = createMessage('worker warning');
      const { transforms, buildSpy, additionalResults, referencedFileTracker, onWarnings } = setup({
        sourcemap: 'external',
        buildImpl: async () =>
          createBuildResult({
            warnings: [warning],
            outputFiles: [workerOutput],
            metafile: {
              inputs: {
                'src/app/worker.ts': { bytes: 10, imports: [] },
                'src/app/helper.ts': { bytes: 20, imports: [] },
              },
              outputs: {},
            },
          }),
      });

      const workerCodePath = await transforms
        .createOptions(false, onWarnings)
        .processWebWorker?.('./worker', importer);

      expect(workerCodePath).toBe('sub/worker-ABCD1234.mjs');
      expect(onWarnings).toHaveBeenCalledOnceWith([warning]);

      const buildOptions = buildSpy.calls.mostRecent().args[0];
      expect(buildOptions).toEqual(
        jasmine.objectContaining({
          platform: 'browser',
          write: false,
          bundle: true,
          metafile: true,
          format: 'esm',
          entryNames: 'worker-[hash]',
          chunkNames: 'worker-chunk-[hash]',
          entryPoints: [join(workspaceRoot, 'src', 'app', 'worker')],
          sourcemap: 'external',
          supported: undefined,
          plugins: undefined,
        }),
      );

      const recorded = additionalResults.get(join(workspaceRoot, 'src', 'app', 'worker'));
      expect(recorded?.outputFiles).toEqual([workerOutput]);
      expect(recorded?.metafile).toBeDefined();

      const tracked = [...referencedFileTracker.referencedFiles];
      expect(tracked).toContain(normalize(join(workspaceRoot, 'src', 'app', 'worker.ts')));
      expect(tracked).toContain(normalize(join(workspaceRoot, 'src', 'app', 'helper.ts')));
    });

    it('rejects output files that do not match the literal-dot worker filename pattern', async () => {
      const importer = join(workspaceRoot, 'src', 'app', 'app.component.ts');
      const { transforms, onWarnings } = setup({
        buildImpl: async () =>
          createBuildResult({
            outputFiles: [createOutputFile(join(outdir, 'worker-ABCD1234Xjs'))],
          }),
      });

      await expectAsync(
        transforms.createOptions(false, onWarnings).processWebWorker?.('./worker', importer),
      ).toBeRejectedWithError('Web Worker bundled code file should always be present.');
    });

    it('deduplicates concurrent worker bundles across equivalent paths, tracks every importer, and clears on reset', async () => {
      const deferred = createDeferred<MockBuildResult>();
      const warning = createMessage('warn once');
      const { transforms, buildSpy, referencedFileTracker, onWarnings } = setup({
        buildImpl: () => deferred.promise,
      });

      const options = transforms.createOptions(false, onWarnings);
      const importerA = join(workspaceRoot, 'src', 'app', 'a.ts');
      const importerB = join(workspaceRoot, 'src', 'other', 'b.ts');

      const firstPromise = options.processWebWorker?.('./worker', importerA);
      const secondPromise = options.processWebWorker?.('../app/worker', importerB);

      expect(buildSpy).toHaveBeenCalledTimes(1);

      deferred.resolve(
        createBuildResult({
          warnings: [warning],
          outputFiles: [createOutputFile(join(outdir, 'worker-11112222.js'))],
          metafile: {
            inputs: { 'src/app/worker.ts': { bytes: 10, imports: [] } },
            outputs: {},
          },
        }),
      );

      expect(await firstPromise).toBe('worker-11112222.js');
      expect(await secondPromise).toBe('worker-11112222.js');
      expect(onWarnings).toHaveBeenCalledTimes(1);

      const invalidated = referencedFileTracker.update(
        new Set([join(workspaceRoot, 'src', 'app', 'worker.ts')]),
      );
      expect(invalidated.has(normalize(importerA))).toBeTrue();
      expect(invalidated.has(normalize(importerB))).toBeTrue();

      // After reset(), the worker is bundled again instead of reusing the prior promise.
      buildSpy.and.resolveTo(
        createBuildResult({
          outputFiles: [createOutputFile(join(outdir, 'worker-33334444.js'))],
        }),
      );
      transforms.reset();

      expect(await options.processWebWorker?.('./worker', importerA)).toBe('worker-33334444.js');
      expect(buildSpy).toHaveBeenCalledTimes(2);
    });

    it('records errors, tracks error file locations, and returns the original path on BuildFailure', async () => {
      const importer = join(workspaceRoot, 'src', 'app', 'app.component.ts');
      const buildError = createMessage('Syntax error', 'src/app/worker.ts');
      const buildWarning = createMessage('warn on failure');
      const failure = Object.assign(new Error('Build failed'), {
        errors: [buildError],
        warnings: [buildWarning],
      });

      const { transforms, additionalResults, referencedFileTracker, onWarnings } = setup({
        buildImpl: async () => {
          throw failure;
        },
      });

      const result = await transforms
        .createOptions(false, onWarnings)
        .processWebWorker?.('./worker', importer);

      expect(result).toBe('./worker');
      expect(onWarnings).toHaveBeenCalledOnceWith([buildWarning]);
      expect(additionalResults.get(join(workspaceRoot, 'src', 'app', 'worker'))).toEqual({
        errors: [buildError],
      });
      expect([...referencedFileTracker.referencedFiles]).toContain(
        normalize(join(workspaceRoot, 'src', 'app', 'worker.ts')),
      );
    });

    it('rethrows unexpected non-BuildFailure errors', async () => {
      const importer = join(workspaceRoot, 'src', 'app', 'app.component.ts');
      const unexpected = new Error('boom');
      const { transforms, onWarnings } = setup({
        buildImpl: async () => {
          throw unexpected;
        },
      });

      await expectAsync(
        transforms.createOptions(false, onWarnings).processWebWorker?.('./worker', importer),
      ).toBeRejectedWith(unexpected);
    });
  });
});

describe('filterUnsuppressedParseWarnings', () => {
  const file = join(workspaceRoot, 'src', 'app', 'app.ts');
  const warning: PartialMessage = { text: 'skipped', location: { file } };

  it('keeps warnings for files without an error', () => {
    const errors: PartialMessage[] = [
      { text: 'other file', location: { file: join(workspaceRoot, 'src', 'other.ts') } },
      { text: 'no location' },
    ];

    expect(filterUnsuppressedParseWarnings([warning], errors, workspaceRoot)).toEqual([warning]);
  });

  it('keeps warnings without a file location', () => {
    const unlocated: PartialMessage = { text: 'skipped' };
    const errors: PartialMessage[] = [{ text: 'error', location: { file } }];

    expect(filterUnsuppressedParseWarnings([unlocated], errors, workspaceRoot)).toEqual([
      unlocated,
    ]);
  });

  it('suppresses warnings for files with an error reported using an absolute POSIX path', () => {
    const errors: PartialMessage[] = [{ text: 'error', location: { file: toPosixPath(file) } }];

    expect(filterUnsuppressedParseWarnings([warning], errors, workspaceRoot)).toEqual([]);
  });

  it('suppresses warnings for files with an error reported relative to the working directory', () => {
    const errors: PartialMessage[] = [
      { text: 'error', location: { file: join('src', 'app', 'app.ts') } },
    ];

    expect(filterUnsuppressedParseWarnings([warning], errors, workspaceRoot)).toEqual([]);
  });

  it('suppresses warnings for replacement files with an error reported for the replaced file', () => {
    const replaced = join(workspaceRoot, 'src', 'env.ts');
    const replacement = join(workspaceRoot, 'src', 'env.prod.ts');
    const replacementWarning: PartialMessage = { text: 'skipped', location: { file: replacement } };
    const errors: PartialMessage[] = [{ text: 'error', location: { file: join('src', 'env.ts') } }];

    expect(
      filterUnsuppressedParseWarnings([replacementWarning], errors, workspaceRoot, {
        [replaced]: replacement,
      }),
    ).toEqual([]);
  });

  it('only suppresses the warnings of files with an error', () => {
    const otherFile = join(workspaceRoot, 'src', 'app', 'other.ts');
    const otherWarning: PartialMessage = { text: 'skipped', location: { file: otherFile } };
    const errors: PartialMessage[] = [{ text: 'error', location: { file } }];

    expect(filterUnsuppressedParseWarnings([warning, otherWarning], errors, workspaceRoot)).toEqual(
      [otherWarning],
    );
  });
});
