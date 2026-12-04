/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import type { OptimizationUnion } from '../builders/application/schema';
import { normalizeOptimization } from './normalize-optimization';

/**
 * Returns the package resolution conditions that a build uses when it has no custom conditions.
 *
 * @param optimizeScripts Whether the build optimizes scripts.
 */
export function getDefaultConditions(optimizeScripts: boolean): string[] {
  return ['module', optimizeScripts ? 'production' : 'development'];
}

/**
 * Returns the custom package resolution conditions of a build, which replace the default conditions.
 * With `keepDefaultConditions`, the default conditions are kept and the custom conditions are added to them.
 *
 * The options may come from a target that was not validated against the application builder schema,
 * so any value that is not a string is ignored.
 *
 * @param options The application build options.
 * @returns The custom conditions, or `undefined` when the build uses the default conditions.
 */
export function resolveCustomConditions(options: {
  conditions?: unknown;
  keepDefaultConditions?: unknown;
  optimization?: unknown;
}): string[] | undefined {
  if (!Array.isArray(options.conditions)) {
    return undefined;
  }

  const conditions = options.conditions.filter(
    (condition): condition is string => typeof condition === 'string',
  );
  if (options.keepDefaultConditions !== true) {
    return conditions;
  }

  const { scripts } = normalizeOptimization(options.optimization as OptimizationUnion | undefined);

  return [...getDefaultConditions(scripts), ...conditions];
}
