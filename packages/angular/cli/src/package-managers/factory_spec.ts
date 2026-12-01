/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { createPackageManager } from './factory';
import { MockHost } from './testing/mock-host';

describe('createPackageManager', () => {
  it('should not run the package manager binary', async () => {
    const host = new MockHost();
    const runCommandSpy = spyOn(host, 'runCommand').and.resolveTo({
      stdout: '10.0.0',
      stderr: '',
    });

    const pm = await createPackageManager({
      cwd: '/project',
      configuredPackageManager: ['npm'],
      host,
    });

    expect(pm.name).toBe('npm');
    expect(runCommandSpy).not.toHaveBeenCalled();
    expect(await pm.getVersion()).toBe('10.0.0');
    expect(runCommandSpy).toHaveBeenCalledTimes(1);
  });
});
