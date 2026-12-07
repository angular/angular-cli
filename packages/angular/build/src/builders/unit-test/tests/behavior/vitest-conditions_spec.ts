/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { execute } from '../../index';
import {
  BASE_OPTIONS,
  describeBuilder,
  UNIT_TEST_BUILDER_INFO,
  setupApplicationTarget,
} from '../setup';

describeBuilder(execute, UNIT_TEST_BUILDER_INFO, (harness) => {
  describe('Behavior: "Vitest build conditions"', () => {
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
        // A dependency that imports `cond-pkg`, to cover packages that are loaded transitively.
        'node_modules/wrapper-pkg/package.json': JSON.stringify({
          name: 'wrapper-pkg',
          version: '1.0.0',
          type: 'module',
          exports: {
            '.': { types: './index.d.ts', default: './index.mjs' },
          },
        }),
        'node_modules/wrapper-pkg/index.d.ts': `export declare const WRAPPED_VALUE: string;`,
        'node_modules/wrapper-pkg/index.mjs': `export { VALUE as WRAPPED_VALUE } from 'cond-pkg';`,
      });
    });

    function writeSpec(expected: string) {
      return harness.writeFile(
        'src/app/app.component.spec.ts',
        `
          import { describe, expect, test } from 'vitest';
          import { VALUE } from 'cond-pkg';
          import { WRAPPED_VALUE } from 'wrapper-pkg';

          describe('cond-pkg', () => {
            test('resolves the expected export', () => {
              expect(VALUE).toBe('${expected}');
            });

            test('resolves the expected export from a dependency', () => {
              expect(WRAPPED_VALUE).toBe('${expected}');
            });
          });
        `,
      );
    }

    for (const environment of [undefined, 'node']) {
      describe(`with the ${environment ?? 'default'} test environment`, () => {
        beforeEach(async () => {
          if (environment) {
            await harness.writeFile(
              'vitest.config.mts',
              `
                import { defineConfig } from 'vitest/config';
                export default defineConfig({
                  test: {
                    environment: '${environment}',
                  },
                });
              `,
            );
          }

          harness.useTarget('test', {
            ...BASE_OPTIONS,
            ...(environment ? { runnerConfig: 'vitest.config.mts' } : {}),
          });
        });

        it('should resolve packages with the development conditions by default', async () => {
          setupApplicationTarget(harness);
          await writeSpec('development-value');

          const { result } = await harness.executeOnce();
          expect(result?.success).toBeTrue();
        });

        it('should resolve packages with the build target conditions', async () => {
          setupApplicationTarget(harness, { conditions: ['my-condition'] });
          await writeSpec('custom-value');

          const { result } = await harness.executeOnce();
          expect(result?.success).toBeTrue();
        });

        it('should not add the default conditions when the build target conditions are empty', async () => {
          setupApplicationTarget(harness, { conditions: [] });
          await writeSpec('default-value');

          const { result } = await harness.executeOnce();
          expect(result?.success).toBeTrue();
        });
      });
    }
  });
});
