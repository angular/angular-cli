/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { createPackageManager } from './factory';
import { NodeJS_HOST } from './host';

describe('createPackageManager', () => {
  it('should not run the package manager binary', async () => {
    const runCommandSpy = spyOn(NodeJS_HOST, 'runCommand').and.resolveTo({
      stdout: '10.0.0',
      stderr: '',
    });

    const pm = await createPackageManager({ cwd: '/tmp', configuredPackageManager: ['npm'] });

    expect(pm.name).toBe('npm');
    expect(runCommandSpy).not.toHaveBeenCalled();
    expect(await pm.getVersion()).toBe('10.0.0');
    expect(runCommandSpy).toHaveBeenCalledTimes(1);
  });
});
