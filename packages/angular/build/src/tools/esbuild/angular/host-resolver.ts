/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type { PluginBuild } from 'esbuild';
import { dirname, normalize } from 'node:path';
import type { AngularHostOptions } from '../../angular/angular-host';
import { rewriteForBazel } from './rewrite-bazel-paths';

/**
 * Creates the {@link AngularHostOptions.resolve} callback for a plugin build. Specifiers are
 * resolved with the build's own resolver, which includes its plugins, conditions, and externals.
 */
export function createHostResolver(build: PluginBuild): NonNullable<AngularHostOptions['resolve']> {
  return async (specifier, importer, kind) => {
    const result = await build.resolve(specifier, {
      kind,
      importer,
      namespace: 'file',
      resolveDir: dirname(importer),
    });

    if (result.errors.length > 0 || !result.path) {
      return undefined;
    }

    // An external module has no namespace when its package is not bundled.
    if (result.external) {
      return { path: result.path, external: true };
    }

    // Modules that are provided by a plugin do not have a file to analyze.
    if (result.namespace !== 'file') {
      return undefined;
    }

    return { path: rewriteForBazel(normalize(result.path)), external: false };
  };
}
