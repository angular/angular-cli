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
        'node_modules/cond-pkg/package.json': JSON.stringify({
          name: 'cond-pkg',
          version: '1.0.0',
          type: 'module',
          exports: {
            '.': {
              'my-condition': { types: './index.d.ts', default: './custom.mjs' },
              types: './index.d.ts',
              default: './default.mjs',
            },
          },
        }),
        'node_modules/cond-pkg/index.d.ts': `export declare const VALUE: string;`,
        'node_modules/cond-pkg/custom.mjs': `export const VALUE = 'custom-value';`,
        'node_modules/cond-pkg/default.mjs': `export const VALUE = 'default-value';`,
      });
    });

    function writeSpec(expected: string) {
      return harness.writeFile(
        'src/app/app.component.spec.ts',
        `
          import { describe, expect, test } from 'vitest';
          import { VALUE } from 'cond-pkg';

          describe('cond-pkg', () => {
            test('resolves the expected export', () => {
              expect(VALUE).toBe('${expected}');
            });
          });
        `,
      );
    }

    it('should resolve packages with the build target conditions', async () => {
      setupApplicationTarget(harness, { conditions: ['my-condition'] });
      await writeSpec('custom-value');

      harness.useTarget('test', {
        ...BASE_OPTIONS,
      });

      const { result } = await harness.executeOnce();
      expect(result?.success).toBeTrue();
    });

    it('should resolve packages with the default conditions when the build target has none', async () => {
      setupApplicationTarget(harness);
      await writeSpec('default-value');

      harness.useTarget('test', {
        ...BASE_OPTIONS,
      });

      const { result } = await harness.executeOnce();
      expect(result?.success).toBeTrue();
    });
  });
});
