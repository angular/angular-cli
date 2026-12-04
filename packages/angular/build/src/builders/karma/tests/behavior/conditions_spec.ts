/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type { BuilderContext } from '@angular-devkit/architect';
import { execute } from '../../application_builder';
import type { KarmaBuilderOptions } from '../../index';
import { BASE_OPTIONS, KARMA_BUILDER_INFO, describeKarmaBuilder } from '../setup';

// The unit-test builder passes the build target's `conditions`, which are not a Karma builder option.
function executeWithConditions(options: KarmaBuilderOptions, context: BuilderContext) {
  return execute({ ...options, conditions: ['my-condition'] }, context);
}

describeKarmaBuilder(executeWithConditions, KARMA_BUILDER_INFO, (harness, setupTarget) => {
  describe('Behavior: "conditions"', () => {
    beforeEach(async () => {
      await setupTarget(harness);
    });

    it('should resolve packages with the provided conditions', async () => {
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
        'src/app/app.component.spec.ts': `
          import { VALUE } from 'cond-pkg';

          describe('cond-pkg', () => {
            it('resolves the expected export', () => {
              expect(VALUE).toBe('custom-value');
            });
          });
        `,
      });

      harness.useTarget('test', {
        ...BASE_OPTIONS,
      });

      const { result } = await harness.executeOnce();
      expect(result?.success).toBeTrue();
    });
  });
});
