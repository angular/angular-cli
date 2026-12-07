/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { execute } from '../../../unit-test';
import { Runner, Schema as UnitTestBuilderOptions } from '../../../unit-test/schema';
import { describeKarmaBuilder } from '../setup';

// The Karma runner of the unit-test builder is tested here, since this test target provides the
// Karma plugins and browsers.
const UNIT_TEST_BUILDER_INFO = Object.freeze({
  name: '@angular/build:unit-test',
  schemaPath: __dirname + '/../../../unit-test/schema.json',
});

const BASE_OPTIONS = Object.freeze<UnitTestBuilderOptions>({
  buildTarget: 'test:build',
  tsConfig: 'src/tsconfig.spec.json',
  runner: Runner.Karma,
  runnerConfig: 'karma.conf.js',
  polyfills: ['./src/polyfills'],
  browsers: ['ChromeHeadlessCI'],
  watch: false,
});

describeKarmaBuilder(execute, UNIT_TEST_BUILDER_INFO, (harness, setupTarget) => {
  describe('Behavior: "unit-test Karma runner build conditions"', () => {
    beforeEach(async () => {
      await harness.writeFiles({
        // `development` is listed first, so it is selected whenever it is an active condition.
        'node_modules/cond-pkg/package.json': JSON.stringify({
          name: 'cond-pkg',
          version: '1.0.0',
          type: 'module',
          exports: {
            '.': {
              types: './index.d.ts',
              development: './development.mjs',
              'my-condition': './custom.mjs',
              default: './default.mjs',
            },
          },
        }),
        'node_modules/cond-pkg/index.d.ts': `export declare const VALUE: string;`,
        'node_modules/cond-pkg/development.mjs': `export const VALUE = 'development-value';`,
        'node_modules/cond-pkg/custom.mjs': `export const VALUE = 'custom-value';`,
        'node_modules/cond-pkg/default.mjs': `export const VALUE = 'default-value';`,
      });

      harness.useTarget('test', {
        ...BASE_OPTIONS,
      });
    });

    function writeSpec(expected: string) {
      return harness.writeFile(
        'src/app/app.component.spec.ts',
        `
          import { VALUE } from 'cond-pkg';

          describe('cond-pkg', () => {
            it('resolves the expected export', () => {
              expect(VALUE).toBe('${expected}');
            });
          });
        `,
      );
    }

    it('should resolve packages with the development conditions by default', async () => {
      await setupTarget(harness);
      await writeSpec('development-value');

      const { result } = await harness.executeOnce();
      expect(result?.success).toBeTrue();
    });

    it('should resolve packages with the build target conditions', async () => {
      await setupTarget(harness, { conditions: ['my-condition'] });
      await writeSpec('custom-value');

      const { result } = await harness.executeOnce();
      expect(result?.success).toBeTrue();
    });

    it('should not add the default conditions when the build target conditions are empty', async () => {
      await setupTarget(harness, { conditions: [] });
      await writeSpec('default-value');

      const { result } = await harness.executeOnce();
      expect(result?.success).toBeTrue();
    });
  });
});
