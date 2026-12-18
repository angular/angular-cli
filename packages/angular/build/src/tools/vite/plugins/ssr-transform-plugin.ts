/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import remapping, { SourceMapInput } from '@ampproject/remapping';
import type * as Vite from 'vite' with {
  'resolution-mode': 'import',
};

export async function createAngularSsrTransformPlugin(workspaceRoot: string): Promise<Vite.Plugin> {
  const { normalizePath } = (await import('vite' as string)) as typeof Vite;

  return {
    name: 'vite:angular-ssr-transform',
    enforce: 'post',
    transform(code, _id, { ssr, inMap }: { ssr?: boolean; inMap?: SourceMapInput } = {}) {
      // Vite passes `{ mappings: '' }` when an earlier plugin returned an empty source map.
      if (
        !ssr ||
        !inMap ||
        (typeof inMap === 'object' && 'mappings' in inMap && inMap.mappings === '')
      ) {
        return null;
      }

      const remappedMap = remapping([inMap], () => null);
      // Set the sourcemap root to the workspace root. This is needed since we set a virtual path as root.
      remappedMap.sourceRoot = normalizePath(workspaceRoot) + '/';

      return {
        code,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        map: remappedMap as any,
      };
    },
  };
}
