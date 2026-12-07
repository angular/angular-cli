/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

export interface PackageConditionsOptions {
  /**
   * The platform condition to include. Omit it for a platform-neutral build, or when the bundler
   * adds the platform condition itself (as esbuild does).
   */
  platform?: 'browser' | 'node';

  /**
   * The Angular framework version. When set, the `angular:linked-<version>` condition is included
   * so that pre-linked package code is used.
   */
  frameworkVersion?: string;

  /**
   * The `conditions` build option. When set, including an empty array, it replaces the default
   * `module` and `development`/`production` conditions.
   */
  customConditions: readonly string[] | undefined;

  /** Whether scripts are optimized, which selects the `production` or `development` condition. */
  optimization: boolean;
}

/**
 * Returns the package export conditions used to resolve packages for a build.
 *
 * The esbuild build, the dev server prebundling, and the Vitest runner use these conditions
 * so that packages resolve the same way in each of them.
 */
export function getPackageConditions(options: PackageConditionsOptions): string[] {
  const conditions = [
    // Required to support rxjs 7.x which will use es5 code if this condition is not present
    'es2015',
    'es2020',
  ];

  if (options.frameworkVersion) {
    // The pre-linked package condition is based on the framework version.
    // Currently this is specific to each patch version of the framework.
    conditions.push('angular:linked-' + options.frameworkVersion);
  }

  if (options.platform) {
    conditions.push(options.platform);
  }

  if (options.customConditions) {
    conditions.push(...options.customConditions);
  } else {
    conditions.push('module', options.optimization ? 'production' : 'development');
  }

  return conditions;
}
