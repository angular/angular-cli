/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { rename } from 'node:fs/promises';
import { buildApplication } from '../../index';
import { APPLICATION_BUILDER_INFO, BASE_OPTIONS, describeBuilder } from '../setup';

describeBuilder(buildApplication, APPLICATION_BUILDER_INFO, (harness) => {
  describe('Behavior: "Rebuilds when input asset changes"', () => {
    beforeEach(async () => {
      // Application code is not needed for styles tests
      await harness.writeFile('src/main.ts', 'console.log("TEST");');
      await harness.writeFile('public/asset.txt', 'foo');
    });

    it('emits updated asset', async () => {
      harness.useTarget('build', {
        ...BASE_OPTIONS,
        assets: [
          {
            glob: '**/*',
            input: 'public',
          },
        ],
        watch: true,
      });

      await harness.executeWithCases([
        async ({ result }) => {
          expect(result?.success).toBeTrue();
          harness.expectFile('dist/browser/asset.txt').content.toContain('foo');

          await harness.writeFile('public/asset.txt', 'bar');
        },
        ({ result }) => {
          expect(result?.success).toBeTrue();
          harness.expectFile('dist/browser/asset.txt').content.toContain('bar');
        },
      ]);
    });

    it('emits an asset replaced by renaming another file over it', async () => {
      harness.useTarget('build', {
        ...BASE_OPTIONS,
        assets: [
          {
            glob: '**/*',
            input: 'public',
          },
        ],
        watch: true,
        // Polling reports a replaced file as modified, while native watchers can report it as added.
        poll: undefined,
      });

      await harness.executeWithCases([
        async ({ result }) => {
          expect(result?.success).toBeTrue();
          harness.expectFile('dist/browser/asset.txt').content.toContain('foo');

          // Editors with atomic save write a temporary file and rename it over the original.
          await harness.writeFile('asset.txt.tmp', 'bar');
          await rename(
            harness.resolvePath('asset.txt.tmp'),
            harness.resolvePath('public/asset.txt'),
          );
        },
        ({ result }) => {
          expect(result?.success).toBeTrue();
          harness.expectFile('dist/browser/asset.txt').content.toContain('bar');
        },
      ]);
    });

    it('restores the shared asset when an override is deleted', async () => {
      await harness.writeFile('theme/asset.txt', 'theme');

      harness.useTarget('build', {
        ...BASE_OPTIONS,
        assets: [
          { glob: '**/*', input: 'public' },
          { glob: '**/*', input: 'public', output: 'static' },
          { glob: '**/*', input: 'theme' },
        ],
        watch: true,
      });

      await harness.executeWithCases([
        async ({ result }) => {
          expect(result?.success).toBeTrue();
          harness.expectFile('dist/browser/asset.txt').content.toBe('theme');
          harness.expectFile('dist/browser/static/asset.txt').content.toBe('foo');

          await harness.writeFile('public/asset.txt', 'updated');
        },
        async ({ result }) => {
          expect(result?.success).toBeTrue();
          harness.expectFile('dist/browser/asset.txt').content.toBe('theme');
          harness.expectFile('dist/browser/static/asset.txt').content.toBe('updated');

          await harness.removeFile('theme/asset.txt');
        },
        ({ result }) => {
          expect(result?.success).toBeTrue();
          harness.expectFile('dist/browser/asset.txt').content.toBe('updated');
          harness.expectFile('dist/browser/static/asset.txt').content.toBe('updated');
        },
      ]);
    });

    it('remove deleted asset from output', async () => {
      await Promise.all([
        harness.writeFile('public/asset-two.txt', 'bar'),
        harness.writeFile('public/asset-one.txt', 'foo'),
      ]);

      harness.useTarget('build', {
        ...BASE_OPTIONS,
        assets: [
          {
            glob: '**/*',
            input: 'public',
          },
        ],
        watch: true,
      });

      await harness.executeWithCases([
        async ({ result }) => {
          expect(result?.success).toBeTrue();
          harness.expectFile('dist/browser/asset-one.txt').toExist();
          harness.expectFile('dist/browser/asset-two.txt').toExist();

          await harness.removeFile('public/asset-two.txt');
        },

        ({ result }) => {
          expect(result?.success).toBeTrue();
          harness.expectFile('dist/browser/asset-one.txt').toExist();
          harness.expectFile('dist/browser/asset-two.txt').toNotExist();
        },
      ]);
    });

    it('remove all outputs of a deleted asset copied to multiple destinations', async () => {
      harness.useTarget('build', {
        ...BASE_OPTIONS,
        assets: [
          {
            glob: '**/*',
            input: 'public',
          },
          {
            glob: '**/*',
            input: 'public',
            output: 'static',
          },
        ],
        watch: true,
      });

      await harness.executeWithCases([
        async ({ result }) => {
          expect(result?.success).toBeTrue();
          harness.expectFile('dist/browser/asset.txt').toExist();
          harness.expectFile('dist/browser/static/asset.txt').toExist();

          await harness.removeFile('public/asset.txt');
        },

        ({ result }) => {
          expect(result?.success).toBeTrue();
          harness.expectFile('dist/browser/asset.txt').toNotExist();
          harness.expectFile('dist/browser/static/asset.txt').toNotExist();
        },
      ]);
    });
  });
});
