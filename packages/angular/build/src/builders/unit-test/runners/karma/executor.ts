/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type { BuilderContext, BuilderOutput } from '@angular-devkit/architect';
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveCustomConditions } from '../../../../utils/resolve-conditions';
import type { ApplicationBuilderInternalOptions } from '../../../application/options';
import type { KarmaBuilderTransformsOptions } from '../../../karma';
import type { KarmaBuilderInternalOptions } from '../../../karma/options';
import { type NormalizedUnitTestBuilderOptions, injectTestingPolyfills } from '../../options';
import type { TestExecutor } from '../api';

export class KarmaExecutor implements TestExecutor {
  constructor(
    private context: BuilderContext,
    private options: NormalizedUnitTestBuilderOptions,
  ) {}

  async *execute(): AsyncIterable<BuilderOutput> {
    const { context, options: unitTestOptions } = this;

    if (unitTestOptions.browserViewport) {
      context.logger.warn(
        'The "karma" test runner does not support the "browserViewport" option. The option will be ignored.',
      );
    }

    if (unitTestOptions.debug) {
      context.logger.warn(
        'The "karma" test runner does not support the "debug" option. The option will be ignored.',
      );
    }

    if (unitTestOptions.setupFiles.length) {
      context.logger.warn(
        'The "karma" test runner does not support the "setupFiles" option. The option will be ignored.',
      );
    }

    if (unitTestOptions.coverage?.include) {
      context.logger.warn(
        'The "karma" test runner does not support the "coverageInclude" option. The option will be ignored.',
      );
    }

    if (unitTestOptions.headless !== undefined) {
      context.logger.warn(
        'The "karma" test runner does not support the "headless" option. The option will be ignored.',
      );
    }

    if (unitTestOptions.providersFile) {
      context.logger.warn(
        'The "karma" test runner does not support the "providersFile" option. The option will be ignored.',
      );
    }

    if (unitTestOptions.outputFile) {
      context.logger.warn(
        'The "karma" test runner does not support the "outputFile" option. The option will be ignored.',
      );
    }

    if (unitTestOptions.coverage?.reporters) {
      context.logger.warn(
        'The "karma" test runner does not support the "coverageReporters" option. The option will be ignored.',
      );
    }

    const buildTargetOptions = (await context.validateOptions(
      await context.getTargetOptions(unitTestOptions.buildTarget),
      await context.getBuilderNameForTarget(unitTestOptions.buildTarget),
    )) as unknown as ApplicationBuilderInternalOptions;

    let karmaConfig: string | undefined;
    if (typeof unitTestOptions.runnerConfig === 'string') {
      karmaConfig = unitTestOptions.runnerConfig;
      context.logger.info(`Using Karma configuration file: ${karmaConfig}`);
    } else if (unitTestOptions.runnerConfig) {
      const potentialPath = path.join(unitTestOptions.projectRoot, 'karma.conf.js');
      try {
        await fs.access(potentialPath);
        karmaConfig = potentialPath;
        context.logger.info(`Using Karma configuration file: ${karmaConfig}`);
      } catch {
        context.logger.info('No Karma configuration file found. Using default configuration.');
      }
    }

    const karmaOptions: KarmaBuilderInternalOptions = {
      karmaConfig,
      tsConfig: unitTestOptions.tsConfig ?? buildTargetOptions.tsConfig,
      polyfills: injectTestingPolyfills(unitTestOptions.polyfills ?? buildTargetOptions.polyfills),
      assets: buildTargetOptions.assets,
      scripts: buildTargetOptions.scripts,
      styles: buildTargetOptions.styles,
      inlineStyleLanguage: buildTargetOptions.inlineStyleLanguage,
      stylePreprocessorOptions: buildTargetOptions.stylePreprocessorOptions,
      externalDependencies: buildTargetOptions.externalDependencies,
      loader: buildTargetOptions.loader,
      define: buildTargetOptions.define,
      include: unitTestOptions.include,
      exclude: unitTestOptions.exclude,
      sourceMap: buildTargetOptions.sourceMap,
      progress: unitTestOptions.buildProgress ?? buildTargetOptions.progress,
      watch: unitTestOptions.watch,
      poll: buildTargetOptions.poll,
      preserveSymlinks: unitTestOptions.preserveSymlinks ?? buildTargetOptions.preserveSymlinks,
      // Karma test builds are not optimized.
      conditions: resolveCustomConditions({ ...buildTargetOptions, optimization: false }),
      browsers: unitTestOptions.browsers?.join(','),
      codeCoverage: unitTestOptions.coverage.enabled,
      codeCoverageExclude: unitTestOptions.coverage.exclude,
      fileReplacements: buildTargetOptions.fileReplacements,
      reporters: unitTestOptions.reporters?.map((reporter) => {
        // Karma only supports string reporters.
        if (Object.keys(reporter[1]).length > 0) {
          context.logger.warn(
            `The "karma" test runner does not support options for the "${reporter[0]}" reporter. The options will be ignored.`,
          );
        }

        return reporter[0];
      }),
      webWorkerTsConfig: buildTargetOptions.webWorkerTsConfig,
      aot: buildTargetOptions.aot,
    };

    const transformOptions = {
      karmaOptions: (options) => {
        if (unitTestOptions.filter) {
          let filter = unitTestOptions.filter;
          if (filter[0] === '/' && filter.at(-1) === '/') {
            this.context.logger.warn(
              'The `--filter` option is always a regular expression. ' +
                'Leading and trailing `/` are not required and will be ignored.',
            );
          } else {
            filter = `/${filter}/`;
          }

          options.client ??= {};
          options.client.args ??= [];
          options.client.args.push('--grep', filter);
        }

        // Add coverage options
        if (unitTestOptions.coverage.enabled) {
          const { thresholds, watermarks } = unitTestOptions.coverage;
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const coverageReporter = ((options as any).coverageReporter ??= {});

          if (thresholds) {
            coverageReporter.check = thresholds.perFile
              ? { each: thresholds }
              : { global: thresholds };
          }

          if (watermarks) {
            coverageReporter.watermarks = watermarks;
          }
        }

        return options;
      },
    } satisfies KarmaBuilderTransformsOptions;

    const { execute } = await import('../../../karma');

    yield* execute(karmaOptions, context, transformOptions);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    // The Karma builder handles its own teardown
  }
}
