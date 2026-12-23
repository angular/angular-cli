/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type { PluginBuild, ResolveResult } from 'esbuild';
import { join, resolve } from 'node:path';
import { createHostResolver } from './host-resolver';

const workspaceRoot = resolve('/project');
const importer = join(workspaceRoot, 'src', 'app', 'app.ts');

function setup(result: Partial<ResolveResult>) {
  const resolveSpy = jasmine.createSpy<PluginBuild['resolve']>('resolve').and.resolveTo({
    errors: [],
    warnings: [],
    path: '',
    external: false,
    sideEffects: false,
    namespace: 'file',
    suffix: '',
    pluginData: undefined,
    ...result,
  });
  const build = { resolve: resolveSpy } as unknown as PluginBuild;

  return { resolveHostModule: createHostResolver(build), resolveSpy };
}

describe('createHostResolver', () => {
  it('resolves relative to the directory of the importer', async () => {
    const { resolveHostModule, resolveSpy } = setup({ path: join(workspaceRoot, 'src', 'a.ts') });

    await resolveHostModule('../a', importer, 'dynamic-import');

    expect(resolveSpy).toHaveBeenCalledOnceWith('../a', {
      kind: 'dynamic-import',
      importer,
      namespace: 'file',
      resolveDir: join(workspaceRoot, 'src', 'app'),
    });
  });

  it('returns the path of a resolved file', async () => {
    const path = join(workspaceRoot, 'src', 'a.ts');
    const { resolveHostModule } = setup({ path });

    expect(await resolveHostModule('../a', importer, 'import-statement')).toEqual({
      path,
      external: false,
    });
  });

  it('returns an external module that the bundler left unresolved', async () => {
    // The result of a package import when packages are not bundled
    const { resolveHostModule } = setup({ path: '@angular/core', external: true, namespace: '' });

    expect(await resolveHostModule('@angular/core', importer, 'import-statement')).toEqual({
      path: '@angular/core',
      external: true,
    });
  });

  it('returns undefined when the specifier cannot be resolved', async () => {
    const { resolveHostModule } = setup({
      errors: [
        {
          id: '',
          pluginName: '',
          text: 'Could not resolve "./missing"',
          location: null,
          notes: [],
          detail: undefined,
        },
      ],
    });

    expect(await resolveHostModule('./missing', importer, 'import-statement')).toBeUndefined();
  });

  it('normalizes the path of a resolved file', async () => {
    const { resolveHostModule } = setup({ path: `${workspaceRoot}/src/app/../a.ts` });

    expect(await resolveHostModule('../a', importer, 'import-statement')).toEqual({
      path: join(workspaceRoot, 'src', 'a.ts'),
      external: false,
    });
  });

  it('returns undefined when the resolved path is empty', async () => {
    const { resolveHostModule } = setup({ path: '' });

    expect(await resolveHostModule('./empty', importer, 'import-statement')).toBeUndefined();
  });

  it('returns undefined for a module that is provided by a plugin', async () => {
    const { resolveHostModule } = setup({ path: 'angular:main', namespace: 'angular:virtual' });

    expect(await resolveHostModule('angular:main', importer, 'import-statement')).toBeUndefined();
  });
});
