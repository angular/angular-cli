/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  setupConditionImport,
  setTargetMapping,
} from '../../../../../../../../modules/testing/builder/src/dev_prod_mode';
import { buildApplication } from '../../index';
import { APPLICATION_BUILDER_INFO, BASE_OPTIONS, describeBuilder } from '../setup';

describeBuilder(buildApplication, APPLICATION_BUILDER_INFO, (harness) => {
  describe('Option: "conditions"', () => {
    beforeEach(async () => {
      await setupConditionImport(harness);
    });

    interface ImportsTestCase {
      name: string;
      mapping: unknown;
      output?: string;
      customConditions?: string[];
    }

    const GOOD_TARGET = './src/good.js';
    const BAD_TARGET = './src/bad.js';

    const emptyArrayCases: ImportsTestCase[] = [
      {
        name: 'default fallback without matching condition',
        mapping: {
          'never': BAD_TARGET,
          'default': GOOD_TARGET,
        },
      },
      {
        name: 'development condition',
        mapping: {
          'development': BAD_TARGET,
          'default': GOOD_TARGET,
        },
      },
      {
        name: 'production condition',
        mapping: {
          'production': BAD_TARGET,
          'default': GOOD_TARGET,
        },
      },
      {
        name: 'browser condition (in browser)',
        mapping: {
          'browser': GOOD_TARGET,
          'default': BAD_TARGET,
        },
      },
      {
        name: 'browser condition (in server)',
        output: 'server/main.server.mjs',
        mapping: {
          'browser': BAD_TARGET,
          'default': GOOD_TARGET,
        },
      },
    ];

    for (const testCase of emptyArrayCases) {
      describe('with empty array ' + testCase.name, () => {
        beforeEach(async () => {
          await setTargetMapping(harness, testCase.mapping);
        });

        it('resolves to expected target', async () => {
          harness.useTarget('build', {
            ...BASE_OPTIONS,
            optimization: true,
            ssr: true,
            server: 'src/main.ts',
            conditions: [],
          });

          const { result } = await harness.executeOnce();

          expect(result?.success).toBeTrue();
          const outputFile = `dist/${testCase.output ?? 'browser/main.js'}`;
          harness.expectFile(outputFile).content.toContain('"good-value"');
          harness.expectFile(outputFile).content.not.toContain('"bad-value"');
        });
      });
    }

    const customCases: ImportsTestCase[] = [
      {
        name: 'default fallback without matching condition',
        mapping: {
          'never': BAD_TARGET,
          'default': GOOD_TARGET,
        },
      },
      {
        name: 'development condition',
        mapping: {
          'development': BAD_TARGET,
          'default': GOOD_TARGET,
        },
      },
      {
        name: 'staging condition',
        mapping: {
          'staging': GOOD_TARGET,
          'production': BAD_TARGET,
          'default': BAD_TARGET,
        },
      },
      {
        name: 'browser condition (in browser)',
        mapping: {
          'browser': GOOD_TARGET,
          'staging': BAD_TARGET,
          'default': BAD_TARGET,
        },
      },
      {
        name: 'browser condition (in server)',
        output: 'server/main.server.mjs',
        mapping: {
          'browser': BAD_TARGET,
          'default': GOOD_TARGET,
        },
      },
    ];

    for (const testCase of customCases) {
      describe('with custom condition ' + testCase.name, () => {
        beforeEach(async () => {
          await setTargetMapping(harness, testCase.mapping);
        });

        it('resolves to expected target', async () => {
          harness.useTarget('build', {
            ...BASE_OPTIONS,
            optimization: true,
            ssr: true,
            server: 'src/main.ts',
            conditions: ['staging'],
          });

          const { result } = await harness.executeOnce();

          expect(result?.success).toBeTrue();
          const outputFile = `dist/${testCase.output ?? 'browser/main.js'}`;
          harness.expectFile(outputFile).content.toContain('"good-value"');
          harness.expectFile(outputFile).content.not.toContain('"bad-value"');
        });
      });
    }
  });

  describe('Option: "keepDefaultConditions"', () => {
    beforeEach(async () => {
      await setupConditionImport(harness);
    });

    const cases: { name: string; optimization: boolean; mapping: unknown }[] = [
      {
        name: 'production condition',
        optimization: true,
        mapping: {
          'development': './src/bad.js',
          'production': './src/good.js',
          'default': './src/bad.js',
        },
      },
      {
        name: 'development condition',
        optimization: false,
        mapping: {
          'production': './src/bad.js',
          'development': './src/good.js',
          'default': './src/bad.js',
        },
      },
      {
        name: 'module condition',
        optimization: true,
        mapping: {
          'module': './src/good.js',
          'default': './src/bad.js',
        },
      },
      {
        name: 'custom condition',
        optimization: true,
        mapping: {
          'staging': './src/good.js',
          'default': './src/bad.js',
        },
      },
    ];

    for (const testCase of cases) {
      it(`resolves the ${testCase.name} with custom conditions`, async () => {
        await setTargetMapping(harness, testCase.mapping);

        harness.useTarget('build', {
          ...BASE_OPTIONS,
          optimization: testCase.optimization,
          conditions: ['staging'],
          keepDefaultConditions: true,
        });

        const { result } = await harness.executeOnce();

        expect(result?.success).toBeTrue();
        harness.expectFile('dist/browser/main.js').content.toContain('"good-value"');
        harness.expectFile('dist/browser/main.js').content.not.toContain('"bad-value"');
      });
    }
  });
});
