/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type { JavaScriptTransformer } from '../internal';
import { ServerSsrMode } from '../../../tools/vite/plugins';
import type { NormalizedDevServerOptions } from '../options';
import { setupServer } from './server';

describe('setupServer', () => {
  const serverOptions = {
    workspaceRoot: '/workspace',
    projectRoot: '/workspace',
    buildTarget: { project: 'app', target: 'build' },
    cacheOptions: { path: '/workspace/.angular/cache', enabled: true },
    servePath: '/',
    port: 4200,
    liveReload: true,
  } as unknown as NormalizedDevServerOptions;

  const externalMetadata = {
    implicitBrowser: ['cond-pkg'],
    implicitServer: ['cond-pkg'],
    explicitBrowser: [],
    explicitServer: [],
  };

  function createConfig(ssrMode: ServerSsrMode, conditions?: string[]) {
    return setupServer(
      serverOptions,
      new Map(),
      new Map(),
      undefined,
      externalMetadata,
      ssrMode,
      {} as JavaScriptTransformer,
      ['es2022'],
      new Map(),
      new Map(),
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      conditions,
    );
  }

  it('should not set resolve conditions when the build has no conditions', async () => {
    const config = await createConfig(ServerSsrMode.InternalSsrMiddleware);

    expect(config.resolve?.conditions).toBeUndefined();
    expect(config.ssr?.resolve?.conditions).toBeUndefined();
  });

  it('should add the build conditions to the browser resolve conditions', async () => {
    const config = await createConfig(ServerSsrMode.NoSsr, ['my-condition']);

    expect(config.resolve?.conditions).toEqual(['browser', 'my-condition']);
  });

  it('should add the build conditions to the SSR resolve conditions', async () => {
    const config = await createConfig(ServerSsrMode.InternalSsrMiddleware, ['my-condition']);

    expect(config.ssr?.resolve?.conditions).toEqual(['node', 'my-condition']);
  });

  it('should keep an empty conditions list instead of using the Vite defaults', async () => {
    const config = await createConfig(ServerSsrMode.InternalSsrMiddleware, []);

    expect(config.resolve?.conditions).toEqual(['browser']);
    expect(config.ssr?.resolve?.conditions).toEqual(['node']);
  });
});
