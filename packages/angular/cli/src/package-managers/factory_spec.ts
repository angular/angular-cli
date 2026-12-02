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
  let host: MockHost;
  let runCommandSpy: jasmine.Spy;

  beforeEach(() => {
    host = new MockHost({ '/project': ['pnpm-lock.yaml'], '/empty': true });
    runCommandSpy = spyOn(host, 'runCommand').and.resolveTo({ stdout: '10.0.0', stderr: '' });
  });

  it('should not run the package manager binary', async () => {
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

  it('should explain that the default package manager is not installed on first use', async () => {
    runCommandSpy.and.rejectWith(new Error('spawn npm ENOENT'));
    const pm = await createPackageManager({ cwd: '/empty', host });

    expect(runCommandSpy).not.toHaveBeenCalled();
    await expectAsync(pm.install()).toBeRejectedWithError(
      /'npm' was selected as the default package manager, but it is not installed/,
    );
  });

  it('should explain that the configured package manager is not installed on first use', async () => {
    runCommandSpy.and.rejectWith(new Error('spawn bun ENOENT'));
    const pm = await createPackageManager({
      cwd: '/project',
      configuredPackageManager: ['bun'],
      host,
    });

    expect(runCommandSpy).not.toHaveBeenCalled();
    await expectAsync(pm.install()).toBeRejectedWithError(
      /The project is configured to use 'bun', but it is not installed/,
    );
  });

  it('should explain that the discovered package manager is not installed on first use', async () => {
    runCommandSpy.and.rejectWith(new Error('spawn pnpm ENOENT'));
    const pm = await createPackageManager({ cwd: '/project', host });

    expect(pm.name).toBe('pnpm');
    await expectAsync(pm.install()).toBeRejectedWithError(
      /The project is configured to use 'pnpm', but it is not installed/,
    );
  });

  it('should not verify the package manager during a dry run', async () => {
    const logger = { debug: () => {}, info: () => {} };
    const pm = await createPackageManager({ cwd: '/project', dryRun: true, logger, host });

    await pm.install();
    expect(runCommandSpy).not.toHaveBeenCalled();
  });

  it('should not verify the package manager when the version is configured', async () => {
    const pm = await createPackageManager({
      cwd: '/project',
      configuredPackageManager: ['pnpm', '9.0.0'],
      host,
    });

    expect(await pm.getVersion()).toBe('9.0.0');
    await pm.install();
    expect(runCommandSpy).toHaveBeenCalledTimes(1);
    expect(runCommandSpy).not.toHaveBeenCalledWith('pnpm', ['--version'], jasmine.anything());
  });
});
