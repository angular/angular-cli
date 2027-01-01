/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type {
  BuildFailure,
  BuildOptions,
  BuildResult,
  Loader,
  Metafile,
  OnStartResult,
  OutputFile,
  PartialMessage,
  PartialNote,
  Plugin,
  PluginBuild,
} from 'esbuild';
import assert from 'node:assert';
import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { type PersistentCacheStore, createPersistentCacheStore } from '../../../utils/cache';
import { maxTransformWorkers, useTypeChecking } from '../../../utils/environment-options';
import { calculateHash, initializeHash } from '../../../utils/hash';
import {
  logCumulativeDurations,
  profileAsync,
  resetCumulativeDurations,
} from '../../../utils/profiling';
import { AngularHostOptions } from '../../angular/angular-host';
import { AngularCompilation, DiagnosticModes } from '../../angular/compilation';
import { transformAngularCode } from '../../angular/transformers/transform';
import { JavaScriptTransformer } from '../../javascript-transformer';
import { LoadResultCache, createCachedLoad } from '../load-result-cache';
import { AngularCompilationContext, PrimaryCompilationContext } from './compilation-state';
import { ComponentStylesheetBundler } from './component-stylesheets';
import { FileReferenceTracker } from './file-reference-tracker';
import { setupJitPluginCallbacks } from './jit-plugin-callbacks';
import { rewriteForBazel } from './rewrite-bazel-paths';
import { SourceFileCache } from './source-file-cache';

type WorkerBundle = BuildResult<{ write: false; metafile: true }> | BuildFailure;

export interface CompilerPluginOptions {
  sourcemap: boolean | 'external';
  tsconfig: string;
  jit?: boolean;

  /**
   * Include class metadata and JIT information in built code.
   * The Angular TestBed APIs require additional metadata for the Angular aspects of the application
   * such as Components, Modules, Pipes, etc.
   * TestBed may also leverage JIT capabilities during testing (e.g., overrideComponent).
   */
  includeTestMetadata?: boolean;

  advancedOptimizations?: boolean;
  thirdPartySourcemaps?: boolean;
  fileReplacements?: Record<string, string>;
  sourceFileCache?: SourceFileCache;
  loadResultCache?: LoadResultCache;
  incremental: boolean;
  externalRuntimeStyles?: boolean;
  instrumentForCoverage?: (request: string) => boolean;
  templateUpdates?: Map<string, string>;
  rootFiles?: string[];
}

// eslint-disable-next-line max-lines-per-function
export function createCompilerPlugin(
  pluginOptions: CompilerPluginOptions,
  compilationContextOrCompilation:
    AngularCompilationContext | AngularCompilation | (() => Promise<AngularCompilation>),
  stylesheetBundler: ComponentStylesheetBundler,
): Plugin {
  return {
    name: 'angular-compiler',
    // eslint-disable-next-line max-lines-per-function
    async setup(build: PluginBuild): Promise<void> {
      let setupWarnings: PartialMessage[] | undefined = [];
      let diagnosticsPromise: ReturnType<AngularCompilation['diagnoseFiles']> | undefined;
      const preserveSymlinks = build.initialOptions.preserveSymlinks;

      // Initialize a worker pool for JavaScript transformations.
      // Webcontainers currently do not support this persistent cache store.
      let cacheStore: PersistentCacheStore | undefined;
      if (pluginOptions.sourceFileCache?.persistentCachePath && !process.versions.webcontainer) {
        try {
          cacheStore = await createPersistentCacheStore(
            path.join(pluginOptions.sourceFileCache.persistentCachePath, 'angular-compiler'),
          );
        } catch (e) {
          setupWarnings.push({
            text: 'Unable to initialize JavaScript cache storage.',
            location: null,
            notes: [
              ...(e as Error).message
                .split('\n')
                .slice(1)
                .map((text) => ({ text })),
              {
                text: 'This will not affect the build output content but may result in slower builds.',
              },
            ],
          });
        }
      }
      const javascriptTransformer = new JavaScriptTransformer(
        {
          sourcemap: !!pluginOptions.sourcemap,
          thirdPartySourcemaps: pluginOptions.thirdPartySourcemaps,
          advancedOptimizations: pluginOptions.advancedOptimizations,
          jit: pluginOptions.jit || pluginOptions.includeTestMetadata,
          maxConcurrency: maxTransformWorkers,
        },
        cacheStore?.createCache('jstransformer'),
      );

      // Setup defines based on the values used by the Angular compiler-cli
      build.initialOptions.define ??= {};
      build.initialOptions.define['ngI18nClosureMode'] ??= 'false';

      // The factory is only relevant for compatibility purposes with the private API.
      // TODO: Update private API in the next major to allow compilation function factory removal here.
      const angularCompilationContext =
        compilationContextOrCompilation instanceof AngularCompilationContext
          ? compilationContextOrCompilation
          : new PrimaryCompilationContext(
              typeof compilationContextOrCompilation === 'function'
                ? await compilationContextOrCompilation()
                : compilationContextOrCompilation,
            );
      const compilation: AngularCompilation | undefined = angularCompilationContext.compilation;

      // The in-memory cache of TypeScript file outputs will be used during the build in `onLoad` callbacks for TS files.
      // A string value indicates direct TS/NG output and a Uint8Array indicates fully transformed code.
      const typeScriptFileCache =
        pluginOptions.sourceFileCache?.typeScriptFileCache ??
        new Map<string, string | Uint8Array>();

      // The resources from component stylesheets and web workers that will be added to the build results output files
      const additionalResults = new Map<
        string,
        { outputFiles?: OutputFile[]; metafile?: Metafile; errors?: PartialMessage[] }
      >();

      // Compilation is initially assumed to have errors until emitted
      let hasCompilationErrors = true;

      // Determines if TypeScript should process JavaScript files based on tsconfig `allowJs` option
      let shouldTsIgnoreJs = true;
      // Determines if transpilation should be handle by TypeScript or esbuild
      let useTypeScriptTranspilation = true;

      // To fully invalidate files, track resource referenced files and their referencing source
      const referencedFileTracker = new FileReferenceTracker();

      // Use the same lookup for the worker loader and its watch dependencies.
      const workerReplacements = new Map<string, string>();
      for (const [file, replacement] of Object.entries(pluginOptions.fileReplacements ?? {})) {
        workerReplacements.set(getWorkerFileKey(file), replacement);
      }
      const workerPlugins = workerReplacements.size
        ? [createWorkerFileReplacementsPlugin(workerReplacements)]
        : undefined;

      // The compiler's synchronous worker callback cannot run esbuild plugins. On-demand
      // transforms also defer bundling so worker diagnostics can be returned from onLoad.
      const pendingWorkers =
        workerPlugins || compilation?.transformFile ? new Map<string, Set<string>>() : undefined;
      let transformWorkers: (
        filename: string,
        contents: string,
        requests: Set<string>,
        diagnostics: OnStartResult,
      ) => Promise<string>;

      // esbuild reports the resolved input path even when a worker loads a replacement.
      const getWorkerInputPath = (input: string) => {
        const file = path.resolve(build.initialOptions.absWorkingDir ?? '', input);

        return workerReplacements.get(getWorkerFileKey(file)) ?? file;
      };

      // eslint-disable-next-line max-lines-per-function
      build.onStart(async () => {
        hasCompilationErrors = true;
        await initializeHash();

        const result: OnStartResult = {
          warnings: setupWarnings,
        };

        if (!angularCompilationContext.isPrimary()) {
          hasCompilationErrors = await angularCompilationContext.waitUntilReady;
          const compilerOptions = await angularCompilationContext.getCompilerOptions();
          shouldTsIgnoreJs = !compilerOptions.allowJs;
          useTypeScriptTranspilation = !!compilerOptions['_useTypeScriptTranspilation'];

          return result;
        }

        angularCompilationContext.markAsInProgress();
        const primaryCompilation = angularCompilationContext.compilation;

        // Reset debug performance tracking
        resetCumulativeDurations();

        // Update the reference tracker and generate a full set of modified files for the
        // Angular compiler which does not have direct knowledge of transitive resource
        // dependencies or web worker processing.
        let modifiedFiles;
        if (pluginOptions.sourceFileCache?.modifiedFiles.size) {
          // TODO: Differentiate between changed input files and stale output files
          modifiedFiles = referencedFileTracker.update(pluginOptions.sourceFileCache.modifiedFiles);
          pluginOptions.sourceFileCache.invalidate(modifiedFiles);
          // External runtime styles are invalidated and rebuilt at the beginning of a rebuild to avoid
          // the need to execute the application bundler for component style only changes.
          if (!pluginOptions.externalRuntimeStyles) {
            stylesheetBundler.invalidate(modifiedFiles);
          }
          // Remove any stale additional results based on modified files
          modifiedFiles.forEach((file) => additionalResults.delete(file));
        }

        if (primaryCompilation.update && pluginOptions.sourceFileCache?.modifiedFiles.size) {
          await primaryCompilation.update(
            modifiedFiles ?? pluginOptions.sourceFileCache.modifiedFiles,
          );
        }

        pendingWorkers?.clear();
        const workerBundles = new Map<string, Promise<WorkerBundle>>();

        // Create Angular compiler host options
        const hostOptions = {
          fileReplacements: pluginOptions.fileReplacements,
          modifiedFiles,
          async transformStylesheet(data, containingFile, stylesheetFile, order, className) {
            let stylesheetResult;
            let resultSource = stylesheetFile ?? containingFile;

            // Stylesheet file only exists for external stylesheets
            if (stylesheetFile) {
              stylesheetResult = await stylesheetBundler.bundleFile(stylesheetFile);
            } else {
              stylesheetResult = await stylesheetBundler.bundleInline(
                data,
                containingFile,
                // Inline stylesheets from a template style element are always CSS; Otherwise, use default.
                containingFile.endsWith('.html') ? 'css' : undefined,
                // When external runtime styles are enabled, an identifier for the style that does not change
                // based on the content is required to avoid emitted JS code changes. Any JS code changes will
                // invalid the output and force a full page reload for HMR cases. The containing file and order
                // of the style within the containing file is used.
                pluginOptions.externalRuntimeStyles
                  ? calculateHash(`${containingFile}${order ?? 0}${className ?? ''}`)
                  : undefined,
              );
              // Adjust result source for inline styles.
              // There may be multiple inline styles with the same containing file and to ensure that the results
              // do not overwrite each other the result source identifier needs to be unique for each. The class
              // name and order fields can be used for this. The structure is arbitrary as long as it is unique.
              resultSource += `?class=${className}&order=${order}`;
            }

            (result.warnings ??= []).push(...stylesheetResult.warnings);
            if (stylesheetResult.errors) {
              (result.errors ??= []).push(...stylesheetResult.errors);

              const { referencedFiles } = stylesheetResult;
              if (referencedFiles) {
                referencedFileTracker.add(containingFile, referencedFiles);
                if (stylesheetFile) {
                  referencedFileTracker.add(stylesheetFile, referencedFiles);
                }
              }

              return '';
            }

            const { contents, outputFiles, metafile, referencedFiles } = stylesheetResult;

            additionalResults.set(resultSource, {
              outputFiles,
              metafile,
            });

            if (referencedFiles) {
              referencedFileTracker.add(containingFile, referencedFiles);
              if (stylesheetFile) {
                // Angular AOT compiler needs modified direct resource files to correctly invalidate its analysis
                referencedFileTracker.add(stylesheetFile, referencedFiles);
              }
            }

            return contents;
          },
          processWebWorker(
            workerFile,
            containingFile,
            diagnostics = result,
            workerResult?: WorkerBundle,
          ) {
            if (!workerResult && pendingWorkers) {
              const normalizedFile = path.normalize(containingFile);
              let requests = pendingWorkers.get(normalizedFile);
              if (!requests) {
                requests = new Set();
                pendingWorkers.set(normalizedFile, requests);
              }
              requests.add(workerFile);

              return workerFile;
            }

            const fullWorkerPath = path.join(path.dirname(containingFile), workerFile);
            if (!workerResult) {
              try {
                workerResult = build.esbuild.buildSync(
                  createWorkerOptions(build, pluginOptions, fullWorkerPath),
                );
              } catch (error) {
                workerResult = getWorkerBuildFailure(error);
              }
            }

            (diagnostics.warnings ??= []).push(...workerResult.warnings);
            if (workerResult.errors.length > 0) {
              if (primaryCompilation.transformFile) {
                // Report failures from this load without replaying them before the next load.
                (diagnostics.errors ??= []).push(...workerResult.errors);
                additionalResults.delete(fullWorkerPath);
              } else {
                additionalResults.set(fullWorkerPath, { errors: workerResult.errors });
              }
              // Track worker file errors to allow rebuilds on changes
              referencedFileTracker.add(
                containingFile,
                workerResult.errors
                  .map((error) => error.location?.file)
                  .filter((file): file is string => !!file)
                  .map(getWorkerInputPath),
              );

              // Return the original path if the build failed
              return workerFile;
            }

            assert('outputFiles' in workerResult, 'Invalid web worker bundle result.');
            additionalResults.set(fullWorkerPath, {
              outputFiles: workerResult.outputFiles,
              metafile: workerResult.metafile,
            });

            referencedFileTracker.add(
              containingFile,
              Object.keys(workerResult.metafile.inputs).map(getWorkerInputPath),
            );

            // Return bundled worker file entry name to be used in the built output
            const workerCodeFile = workerResult.outputFiles.find((file) =>
              /^worker-[A-Z0-9]{8}.[cm]?js$/.test(path.basename(file.path)),
            );
            assert(workerCodeFile, 'Web Worker bundled code file should always be present.');
            const workerCodePath = path.relative(
              build.initialOptions.outdir ?? '',
              workerCodeFile.path,
            );

            return workerCodePath.replaceAll('\\', '/');
          },
        } satisfies AngularHostOptions;

        transformWorkers = async (filename, contents, requests, diagnostics) => {
          const bundles = new Map<string, WorkerBundle>();
          await Promise.all(
            Array.from(requests, async (request) => {
              const workerFile = path.join(path.dirname(filename), request);
              let bundle = workerBundles.get(workerFile);
              if (!bundle) {
                const options = createWorkerOptions(
                  build,
                  pluginOptions,
                  workerFile,
                  workerPlugins,
                );
                // Concurrent transforms can reference the same worker.
                bundle = build.esbuild.build(options).catch(getWorkerBuildFailure);
                workerBundles.set(workerFile, bundle);
              }
              bundles.set(request, await bundle);
            }),
          );

          // Revisit only files containing workers, preserving the original source maps.
          return transformAngularCode(filename, contents, {
            processWebWorker: (worker, containingFile) =>
              hostOptions.processWebWorker(
                worker,
                containingFile,
                diagnostics,
                bundles.get(worker),
              ),
            isJavaScript: pluginOptions.jit || useTypeScriptTranspilation,
            sourcemap: !!pluginOptions.sourcemap,
          });
        };

        // Initialize the Angular compilation for the current build.
        // In watch mode, previous build state will be reused.
        let referencedFiles;
        let externalStylesheets;
        try {
          const initializationResult = await primaryCompilation.initialize(
            pluginOptions.tsconfig,
            hostOptions,
            {
              sourcemap: !!pluginOptions.sourcemap,
              preserveSymlinks,
              cachePath: pluginOptions.sourceFileCache?.persistentCachePath,
              externalRuntimeStyles: pluginOptions.externalRuntimeStyles,
              enableHmr: !!pluginOptions.templateUpdates,
              instrumentForCoverage: !!pluginOptions.instrumentForCoverage,
              includeTestMetadata: !!pluginOptions.includeTestMetadata,
              customConditions: build.initialOptions.conditions,
              rootFiles: pluginOptions.rootFiles,
              basePath: build.initialOptions.absWorkingDir,
            },
          );

          if (initializationResult.warnings?.length) {
            setupWarnings?.push(...initializationResult.warnings);
          }

          angularCompilationContext.setCompilerOptions(initializationResult.compilerOptions);
          shouldTsIgnoreJs = !initializationResult.compilerOptions.allowJs;
          useTypeScriptTranspilation =
            !!initializationResult.compilerOptions['_useTypeScriptTranspilation'];
          referencedFiles = initializationResult.referencedFiles;
          externalStylesheets = initializationResult.externalStylesheets;

          if (initializationResult.templateUpdates) {
            // Propagate any template updates
            initializationResult.templateUpdates.forEach((value, key) =>
              pluginOptions.templateUpdates?.set(key, value),
            );
          }
        } catch (error) {
          (result.errors ??= []).push({
            text: 'Angular compilation initialization failed.',
            location: null,
            notes: [
              {
                text: error instanceof Error ? (error.stack ?? error.message) : `${error}`,
                location: null,
              },
            ],
          });

          // Initialization failure prevents further compilation steps
          hasCompilationErrors = true;
          angularCompilationContext.markAsReady(true);

          return result;
        }

        if (externalStylesheets) {
          // Process any new external stylesheets
          for (const [stylesheetFile, externalId] of externalStylesheets) {
            await bundleExternalStylesheet(
              stylesheetBundler,
              stylesheetFile,
              externalId,
              result,
              additionalResults,
            );
          }
        }

        // Update TypeScript file output cache for all affected files if not using on-demand transforms
        if (!primaryCompilation.transformFile) {
          try {
            await profileAsync('NG_EMIT_TS', async () => {
              for (const { filename, contents } of await primaryCompilation.emitAffectedFiles()) {
                const normalizedFile = path.normalize(filename);
                const requests = pendingWorkers?.get(normalizedFile);
                typeScriptFileCache.set(
                  normalizedFile,
                  requests
                    ? await transformWorkers(filename, contents, requests, result)
                    : contents,
                );
              }
            });
          } catch (error) {
            (result.errors ??= []).push({
              text: 'Angular compilation emit failed.',
              location: null,
              notes: [
                {
                  text: error instanceof Error ? (error.stack ?? error.message) : `${error}`,
                  location: null,
                },
              ],
            });
          }

          const diagnosticModes = useTypeChecking
            ? DiagnosticModes.All
            : DiagnosticModes.All & ~DiagnosticModes.Semantic;
          diagnosticsPromise = primaryCompilation.diagnoseFiles(diagnosticModes).catch((error) => ({
            errors: [
              {
                text: 'Angular compilation diagnostics failed.',
                notes: [
                  {
                    text: error instanceof Error ? (error.stack ?? error.message) : String(error),
                  },
                ],
              },
            ],
          }));
        }

        // Add errors from failed additional results.
        // This must be done after emit to capture latest web worker results.
        for (const { errors } of additionalResults.values()) {
          if (errors) {
            (result.errors ??= []).push(...errors);
          }
        }

        // Store referenced files for updated file watching if enabled
        if (pluginOptions.sourceFileCache) {
          pluginOptions.sourceFileCache.referencedFiles = primaryCompilation.transformFile
            ? referencedFiles
            : [...referencedFiles, ...referencedFileTracker.referencedFiles];
        }

        hasCompilationErrors = !!result.errors?.length;

        // Reset the setup warnings so that they are only shown during the first build.
        setupWarnings = undefined;

        angularCompilationContext.markAsReady(hasCompilationErrors);

        return result;
      });

      build.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, async (args) => {
        const request = rewriteForBazel(
          path.normalize(pluginOptions.fileReplacements?.[path.normalize(args.path)] ?? args.path),
        );
        const isJS = /\.[cm]?js$/.test(request);

        // Skip TS load attempt if JS TypeScript compilation not enabled and file is JS
        if (shouldTsIgnoreJs && isJS) {
          return undefined;
        }

        // The filename is currently used as a cache key. Since the cache is memory only,
        // the options cannot change and do not need to be represented in the key. If the
        // cache is later stored to disk, then the options that affect transform output
        // would need to be added to the key as well as a check for any change of content.
        let contents = typeScriptFileCache.get(request);
        let directContents: string | undefined;
        let diagnostics: OnStartResult | undefined;

        if (contents === undefined && compilation?.transformFile) {
          try {
            directContents = await readFile(request, 'utf-8');
            const transformResult = await compilation.transformFile(request, directContents);
            if (transformResult) {
              contents = transformResult.contents;
              if (transformResult.watchFiles) {
                referencedFileTracker.add(request, transformResult.watchFiles);
              }

              const requests = pendingWorkers?.get(request);
              if (requests) {
                diagnostics = {};
                contents = await transformWorkers(request, contents, requests, diagnostics);
                if (diagnostics.errors?.length) {
                  return diagnostics;
                }
              }
            }
          } catch (error) {
            return {
              errors: [
                {
                  text: 'Angular compilation transform failed.',
                  location: { file: request },
                  notes: [
                    {
                      text: error instanceof Error ? (error.stack ?? error.message) : `${error}`,
                      location: null,
                    },
                  ],
                },
              ],
            };
          }
        }

        if (contents === undefined) {
          // If the Angular compilation had errors the file may not have been emitted.
          // To avoid additional errors about missing files, return empty contents.
          if (hasCompilationErrors) {
            return { contents: '', loader: 'js' };
          }

          // No TS result indicates the file is not part of the TypeScript program.
          // If allowJs is enabled and the file is JS then defer to the next load hook.
          if (!shouldTsIgnoreJs && isJS) {
            return undefined;
          }

          const diangosticRoot = build.initialOptions.absWorkingDir ?? '';

          // Evaluate whether the file requires the Angular compiler transpilation.
          // If not, issue a warning but allow bundler to process the file (no type-checking).
          directContents ??= await readFile(request, 'utf-8');
          if (!requiresAngularCompiler(directContents)) {
            return {
              warnings: [createMissingFileDiagnostic(request, args.path, diangosticRoot, false)],
              contents: directContents,
              loader: 'ts',
              resolveDir: path.dirname(request),
            };
          }

          // Otherwise return an error
          return {
            errors: [createMissingFileDiagnostic(request, args.path, diangosticRoot, true)],
          };
        } else if (typeof contents === 'string' && (useTypeScriptTranspilation || isJS)) {
          // A string indicates untransformed output from the TS/NG compiler.
          // This step is unneeded when using esbuild transpilation.
          contents = await javascriptTransformer.transformData(request, contents, {
            skipLinker: true,
            sideEffects: () => hasSideEffects(request),
            instrumentForCoverage: pluginOptions.instrumentForCoverage?.(request),
          });

          // Store as the returned Uint8Array to allow caching the fully transformed code
          typeScriptFileCache.set(request, contents);
        }

        let loader: Loader;
        if (useTypeScriptTranspilation || isJS) {
          // TypeScript has transpiled to JS or is already JS
          loader = 'js';
        } else if (request.at(-1) === 'x') {
          // TSX and TS have different syntax rules. Only set if input is a TSX file.
          loader = 'tsx';
        } else {
          // Otherwise, directly bundle TS
          loader = 'ts';
        }

        return {
          contents,
          loader,
          warnings: diagnostics?.warnings,
          resolveDir: path.dirname(request),
        };
      });

      build.onLoad(
        { filter: /\.[cm]?js$/ },
        createCachedLoad(pluginOptions.loadResultCache, async (args) => {
          let request = rewriteForBazel(args.path);
          if (pluginOptions.fileReplacements) {
            const replacement = pluginOptions.fileReplacements[path.normalize(args.path)];
            if (replacement) {
              request = path.normalize(replacement);
            }
          }

          return profileAsync(
            'NG_EMIT_JS*',
            async () => {
              const contents = await javascriptTransformer.transformFile(request, {
                skipLinker: pluginOptions.jit,
                sideEffects: () => hasSideEffects(request),
              });

              return {
                contents,
                loader: 'js',
                resolveDir: path.dirname(request),
                watchFiles: request !== args.path ? [request] : undefined,
              };
            },
            true,
          );
        }),
      );

      // Add a load handler if there are file replacement option entries for JSON files
      if (
        pluginOptions.fileReplacements &&
        Object.keys(pluginOptions.fileReplacements).some((value) => value.endsWith('.json'))
      ) {
        build.onLoad(
          { filter: /\.json$/ },
          createCachedLoad(pluginOptions.loadResultCache, async (args) => {
            const replacement = pluginOptions.fileReplacements?.[path.normalize(args.path)];
            if (replacement) {
              return {
                contents: await readFile(path.normalize(replacement)),
                loader: 'json' as const,
                watchFiles: [replacement],
              };
            }

            // If no replacement defined, let esbuild handle it directly
            return null;
          }),
        );
      }

      // Setup bundling of component templates and stylesheets when in JIT mode
      if (pluginOptions.jit) {
        setupJitPluginCallbacks(
          build,
          stylesheetBundler,
          additionalResults,
          pluginOptions.loadResultCache,
        );
      }

      build.onEnd(async (result) => {
        // Ensure other compilations are unblocked if the main compilation throws during start
        if (angularCompilationContext.isPrimary()) {
          angularCompilationContext.markAsReady(hasCompilationErrors);
        }

        // On-demand transforms discover referenced files after onStart has completed.
        if (compilation?.transformFile && pluginOptions.sourceFileCache?.referencedFiles) {
          pluginOptions.sourceFileCache.referencedFiles = [
            ...pluginOptions.sourceFileCache.referencedFiles,
            ...referencedFileTracker.referencedFiles,
          ];
        }

        for (const { outputFiles, metafile } of additionalResults.values()) {
          // Add any additional output files to the main output files
          if (outputFiles?.length) {
            result.outputFiles?.push(...outputFiles);
          }

          // Combine additional metafiles with main metafile
          if (result.metafile && metafile) {
            // Append the existing object, by appending to it we prevent unnecessary new objections creations with spread
            // mitigating significant performance overhead for large apps.
            // See: https://bugs.chromium.org/p/v8/issues/detail?id=11536
            Object.assign(result.metafile.inputs, metafile.inputs);
            for (const [outputPath, output] of Object.entries(metafile.outputs)) {
              // Two stylesheets can bundle to the same output file. Clone the inputs on first
              // insert so colliding inputs can be unioned in place with Object.assign, keeping
              // every input attributed without per-collision spread allocations and leaving the
              // cached `additionalResults` metafile untouched.
              const existing = result.metafile.outputs[outputPath];
              if (existing) {
                Object.assign(existing.inputs, output.inputs);
              } else {
                result.metafile.outputs[outputPath] = {
                  ...output,
                  inputs: { ...output.inputs },
                };
              }
            }
          }
        }

        logCumulativeDurations();

        if (diagnosticsPromise) {
          try {
            const diagnostics = await diagnosticsPromise;
            const errors = diagnostics.errors?.length ? diagnostics.errors : undefined;
            const warnings = diagnostics.warnings?.length ? diagnostics.warnings : undefined;

            if (errors || warnings) {
              return { errors, warnings };
            }
          } finally {
            diagnosticsPromise = undefined;
          }
        }
      });

      build.onDispose(() => {
        void angularCompilationContext.dispose();
        void javascriptTransformer.close();
        void cacheStore?.close();
      });

      /**
       * Checks if the file has side-effects when `advancedOptimizations` is enabled.
       */
      async function hasSideEffects(path: string): Promise<boolean | undefined> {
        if (!pluginOptions.advancedOptimizations) {
          return undefined;
        }

        const { sideEffects } = await build.resolve(path, {
          kind: 'import-statement',
          resolveDir: build.initialOptions.absWorkingDir ?? '',
        });

        return sideEffects;
      }
    },
  };
}

async function bundleExternalStylesheet(
  stylesheetBundler: ComponentStylesheetBundler,
  stylesheetFile: string,
  externalId: string | boolean,
  result: OnStartResult,
  additionalResults: Map<
    string,
    { outputFiles?: OutputFile[]; metafile?: Metafile; errors?: PartialMessage[] }
  >,
) {
  const styleResult = await stylesheetBundler.bundleFile(stylesheetFile, externalId);

  (result.warnings ??= []).push(...styleResult.warnings);
  if (styleResult.errors) {
    (result.errors ??= []).push(...styleResult.errors);
  } else {
    const { outputFiles, metafile } = styleResult;
    // Clear inputs to prevent triggering a rebuild of the application code for component
    // stylesheet file only changes when the dev server enables the internal-only external
    // stylesheet option. This does not affect builds since only the dev server can enable
    // the internal option.
    metafile.inputs = {};
    additionalResults.set(stylesheetFile, {
      outputFiles,
      metafile,
    });
  }
}

function createWorkerOptions(
  build: PluginBuild,
  pluginOptions: CompilerPluginOptions,
  workerFile: string,
  plugins?: Plugin[],
) {
  return {
    ...build.initialOptions,
    platform: 'browser',
    write: false,
    bundle: true,
    metafile: true,
    format: 'esm',
    entryNames: 'worker-[hash]',
    chunkNames: 'worker-chunk-[hash]',
    entryPoints: [workerFile],
    sourcemap: pluginOptions.sourcemap,
    // Zone.js is not used in Web workers so no need to disable
    supported: undefined,
    // Do not run application plugins (including the Angular compiler) in workers.
    plugins,
  } satisfies BuildOptions;
}

function getWorkerBuildFailure(error: unknown): BuildFailure {
  if (error && typeof error === 'object' && 'errors' in error && 'warnings' in error) {
    return error as BuildFailure;
  }
  throw error;
}

function getWorkerFileKey(file: string): string {
  const normalized = path.normalize(file);

  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

// esbuild's default loader uses the original path, which can have a different extension.
const WORKER_REPLACEMENT_LOADERS = new Map<string, Loader>([
  ['.js', 'js'],
  ['.jsx', 'jsx'],
  ['.ts', 'ts'],
  ['.tsx', 'tsx'],
  ['.json', 'json'],
  ['.css', 'css'],
  ['.txt', 'text'],
]);

function getWorkerReplacementLoader(file: string, loaders: BuildOptions['loader']): Loader {
  if (loaders) {
    // Like esbuild, prefer the longest configured suffix (e.g. .raw.json over .json).
    const name = path.basename(file);
    for (let dot = name.indexOf('.'); dot !== -1; dot = name.indexOf('.', dot + 1)) {
      const loader = loaders[name.slice(dot)];
      if (loader) {
        return loader;
      }
    }
  }

  const extension = path.extname(file).replace(/^\.[cm]([jt]sx?)$/, '.$1');

  return WORKER_REPLACEMENT_LOADERS.get(extension) ?? 'default';
}

function createWorkerFileReplacementsPlugin(fileReplacements: ReadonlyMap<string, string>): Plugin {
  // Filter by filename to avoid calling into JavaScript for every file with the same extension.
  // Check the full normalized path in onLoad to distinguish files in different directories.
  const targets = Array.from(fileReplacements.keys(), (file) =>
    path.basename(file).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
  );
  const filter = new RegExp(
    String.raw`[/\\](?:${targets.join('|')})$`,
    process.platform === 'win32' ? 'i' : '',
  );

  return {
    name: 'angular-worker-file-replacements',
    setup(build) {
      build.onLoad({ filter, namespace: 'file' }, async (args) => {
        const replacement = fileReplacements.get(getWorkerFileKey(args.path));
        if (!replacement) {
          return;
        }

        return {
          contents: await readFile(replacement),
          loader: getWorkerReplacementLoader(replacement, build.initialOptions.loader),
          resolveDir: path.dirname(replacement),
          watchFiles: [replacement],
        };
      });
    },
  };
}

function createMissingFileDiagnostic(
  request: string,
  original: string,
  root: string,
  angular: boolean,
): PartialMessage {
  const relativeRequest = path.relative(root, request);
  const notes: PartialNote[] = [];

  if (angular) {
    notes.push({
      text:
        `Files containing Angular metadata ('@Component'/'@Directive'/etc.) must be part of the TypeScript compilation.` +
        ` You can ensure the file is part of the TypeScript program via the 'files' or 'include' property.`,
    });
  } else {
    notes.push({
      text:
        `The file will be bundled and included in the output but will not be type-checked at build time.` +
        ` To remove this message you can add the file to the TypeScript program via the 'files' or 'include' property.`,
    });
  }

  const relativeOriginal = path.relative(root, original);
  if (relativeRequest !== relativeOriginal) {
    notes.push({
      text: `File is requested from a file replacement of '${relativeOriginal}'.`,
    });
  }

  const diagnostic = {
    text: `File '${relativeRequest}' not found in TypeScript compilation.`,
    notes,
  };

  return diagnostic;
}

const POTENTIAL_METADATA_REGEX = /@angular\/core|@Component|@Directive|@Injectable|@Pipe|@NgModule/;

function requiresAngularCompiler(contents: string): boolean {
  return POTENTIAL_METADATA_REGEX.test(contents);
}
