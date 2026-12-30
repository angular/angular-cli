/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { logging } from '@angular-devkit/core';
import assert from 'node:assert';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { lastValueFrom } from 'rxjs';
import { SchematicTestRunner } from '../../testing';
import { empty } from '../tree/static';

describe('SchematicTestRunner.callRule', () => {
  let tempRoot: string;
  let runner: SchematicTestRunner;

  beforeAll(async () => {
    const baseTmpDir = process.env['TEST_TMPDIR'];
    assert(baseTmpDir, 'TEST_TMPDIR is not set');
    tempRoot = await mkdtemp(join(baseTmpDir, 'schematic-test-runner-'));
    await writeFile(join(tempRoot, 'collection.json'), JSON.stringify({ schematics: {} }));
  });

  afterAll(async () => {
    if (tempRoot) {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  beforeEach(() => {
    runner = new SchematicTestRunner('test', join(tempRoot, 'collection.json'));
  });

  it('uses the test runner logger by default', async () => {
    const info = spyOn(runner.logger, 'info');
    const tree = empty();
    const result = await lastValueFrom(
      runner.callRule((host, context) => {
        context.logger.info('Hello world!');

        return host;
      }, tree),
    );

    expect(result).toBe(tree);
    expect(info).toHaveBeenCalledWith('Hello world!');
  });

  it('honors an explicit parent logger and preserves the other context options', async () => {
    const logger = new logging.Logger('custom');
    const info = spyOn(logger, 'info');
    const runnerInfo = spyOn(runner.logger, 'info');

    await lastValueFrom(
      runner.callRule(
        (host, context) => {
          expect(context.debug).toBeTrue();
          expect(context.interactive).toBeFalse();
          expect(context.logger).toBe(logger);
          context.logger.info('Hello world!');

          return host;
        },
        empty(),
        { logger, debug: true, interactive: false },
      ),
    );

    expect(info).toHaveBeenCalledWith('Hello world!');
    expect(runnerInfo).not.toHaveBeenCalled();
  });
});
