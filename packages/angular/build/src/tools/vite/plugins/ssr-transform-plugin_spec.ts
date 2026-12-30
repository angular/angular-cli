/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { createAngularSsrTransformPlugin } from './ssr-transform-plugin';

type TransformHook = (
  code: string,
  id: string,
  options?: { ssr?: boolean; inMap?: unknown },
) => { code: string; map: { sources: string[]; sourceRoot?: string } } | null;

describe('createAngularSsrTransformPlugin', () => {
  let transform: TransformHook;

  beforeEach(async () => {
    const plugin = await createAngularSsrTransformPlugin('/workspace');
    transform = plugin.transform as unknown as TransformHook;
  });

  it('should not transform non-SSR code', () => {
    const inMap = { version: 3, sources: ['main.ts'], names: [], mappings: 'AAAA' };

    expect(transform('code', 'main.js', { ssr: false, inMap })).toBeNull();
  });

  it('should not transform code without a source map', () => {
    expect(transform('code', 'main.js', { ssr: true })).toBeNull();
  });

  it('should not transform code with an empty source map', () => {
    expect(transform('code', 'main.js', { ssr: true, inMap: { mappings: '' } })).toBeNull();
  });

  it('should set the workspace root as the source root of a source map', () => {
    const inMap = { version: 3, sources: ['main.ts'], names: [], mappings: 'AAAA' };

    const result = transform('code', 'main.js', { ssr: true, inMap });

    expect(result?.code).toBe('code');
    expect(result?.map.sources).toEqual(['main.ts']);
    expect(result?.map.sourceRoot).toBe('/workspace/');
  });
});
