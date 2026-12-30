/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { ServerSsrMode } from '../../../tools/vite/plugins';
import { Platform } from '../../application/schema';
import type { JavaScriptTransformer } from '../internal';
import type { NormalizedDevServerOptions } from '../options';
import { DevServerConditions, getDevServerConditions, setupServer } from './server';

describe('getDevServerConditions', () => {
  it('should use the development defaults when scripts are not optimized', () => {
    expect(getDevServerConditions({ optimization: false })).toEqual({
      browser: ['es2015', 'es2020', 'browser', 'module', 'development'],
      server: ['es2015', 'es2020', 'node', 'module', 'development'],
    });
  });

  it('should use the production defaults when optimization is not set', () => {
    expect(getDevServerConditions({})).toEqual({
      browser: ['es2015', 'es2020', 'browser', 'module', 'production'],
      server: ['es2015', 'es2020', 'node', 'module', 'production'],
    });
  });

  it('should replace the defaults with the custom conditions', () => {
    expect(getDevServerConditions({ conditions: ['my-condition'], optimization: false })).toEqual({
      browser: ['es2015', 'es2020', 'browser', 'my-condition'],
      server: ['es2015', 'es2020', 'node', 'my-condition'],
    });
  });

  it('should replace the defaults with an empty list of conditions', () => {
    expect(getDevServerConditions({ conditions: [], optimization: false })).toEqual({
      browser: ['es2015', 'es2020', 'browser'],
      server: ['es2015', 'es2020', 'node'],
    });
  });

  it('should not add the node condition for a neutral server platform', () => {
    const { server } = getDevServerConditions({
      optimization: false,
      ssr: { entry: 'src/server.ts', platform: Platform.Neutral },
    });

    expect(server).toEqual(['es2015', 'es2020', 'module', 'development']);
  });
});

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

  const conditions: DevServerConditions = {
    browser: ['es2015', 'es2020', 'browser', 'my-condition'],
    server: ['es2015', 'es2020', 'node', 'my-condition'],
  };

  function createConfig(ssrMode: ServerSsrMode) {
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
      conditions,
      undefined,
      { scripts: true, styles: true, vendor: false },
    );
  }

  it('should resolve and prebundle browser dependencies with the browser conditions', async () => {
    const config = await createConfig(ServerSsrMode.NoSsr);

    expect(config.resolve?.conditions).toEqual(conditions.browser);
  });

  it('should resolve and prebundle server dependencies with the server conditions', async () => {
    const config = await createConfig(ServerSsrMode.InternalSsrMiddleware);

    expect(config.ssr?.resolve?.conditions).toEqual(conditions.server);
  });
});
