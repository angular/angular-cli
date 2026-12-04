/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type { BuilderContext } from '@angular-devkit/architect';
import { resolve } from 'node:path';
import type { ApplicationBuilderInternalOptions } from '../application/options';
import { Schema as KarmaBuilderOptions } from './schema';

/**
 * Karma builder options that are not part of the builder schema.
 * They are set by the unit-test builder from the build target.
 */
export type KarmaBuilderInternalOptions = KarmaBuilderOptions &
  Pick<ApplicationBuilderInternalOptions, 'conditions'>;

export type NormalizedKarmaBuilderOptions = ReturnType<typeof normalizeOptions>;

export function normalizeOptions(context: BuilderContext, options: KarmaBuilderInternalOptions) {
  const {
    sourceMap,
    karmaConfig,
    browsers,
    watch = true,
    include = [],
    exclude = [],
    reporters = [],
    ...rest
  } = options;

  let normalizedBrowsers: string[] | undefined;
  if (typeof options.browsers === 'string' && options.browsers) {
    normalizedBrowsers = options.browsers.split(',').map((browser) => browser.trim());
  } else if (options.browsers === false) {
    normalizedBrowsers = [];
  }

  // Split along commas to make it more natural, and remove empty strings.
  const normalizedReporters = reporters
    .reduce<string[]>((acc, curr) => acc.concat(curr.split(',')), [])
    .filter((x) => !!x);

  // Sourcemaps are always needed when code coverage is enabled.
  const normalizedSourceMap = options.codeCoverage
    ? {
        scripts: true,
        styles: true,
        vendor: true,
      }
    : sourceMap;

  return {
    ...rest,
    sourceMap: normalizedSourceMap,
    karmaConfig: karmaConfig ? resolve(context.workspaceRoot, karmaConfig) : undefined,
    reporters: normalizedReporters.length ? normalizedReporters : undefined,
    browsers: normalizedBrowsers,
    watch,
    include,
    exclude,
  };
}
