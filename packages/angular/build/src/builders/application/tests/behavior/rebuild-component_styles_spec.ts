/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { readdirSync } from 'node:fs';
import { type ApplicationBuilderOptions, buildApplication } from '../../index';
import { APPLICATION_BUILDER_INFO, BASE_OPTIONS, describeBuilder } from '../setup';

/**
 * Maximum time in milliseconds for single build/rebuild
 * This accounts for CI variability.
 */
export const BUILD_TIMEOUT = 30_000;

describeBuilder(buildApplication, APPLICATION_BUILDER_INFO, (harness) => {
  describe('Behavior: "Rebuilds when component stylesheets change"', () => {
    for (const aot of [true, false]) {
      it(`updates component when imported sass changes with ${aot ? 'AOT' : 'JIT'}`, async () => {
        harness.useTarget('build', {
          ...BASE_OPTIONS,
          watch: true,
          aot,
        });

        await harness.modifyFile('src/app/app.component.ts', (content) =>
          content.replace('app.component.css', 'app.component.scss'),
        );
        await harness.writeFile('src/app/app.component.scss', "@import './a';");
        await harness.writeFile('src/app/a.scss', '$primary: aqua;\\nh1 { color: $primary; }');

        await harness.executeWithCases([
          async ({ result }) => {
            expect(result?.success).toBe(true);

            harness.expectFile('dist/browser/main.js').content.toContain('color: aqua');
            harness.expectFile('dist/browser/main.js').content.not.toContain('color: blue');

            await harness.writeFile('src/app/a.scss', '$primary: blue;\\nh1 { color: $primary; }');
          },
          async ({ result }) => {
            expect(result?.success).toBe(true);

            harness.expectFile('dist/browser/main.js').content.not.toContain('color: aqua');
            harness.expectFile('dist/browser/main.js').content.toContain('color: blue');

            await harness.writeFile('src/app/a.scss', '$primary: green;\\nh1 { color: $primary; }');
          },
          ({ result }) => {
            expect(result?.success).toBe(true);

            harness.expectFile('dist/browser/main.js').content.not.toContain('color: aqua');
            harness.expectFile('dist/browser/main.js').content.not.toContain('color: blue');
            harness.expectFile('dist/browser/main.js').content.toContain('color: green');
          },
        ]);
      });
    }

    it('rebuilds component after error on rebuild from transitive import', async () => {
      harness.useTarget('build', {
        ...BASE_OPTIONS,
        watch: true,
      });

      await harness.modifyFile('src/app/app.component.ts', (content) =>
        content.replace('app.component.css', 'app.component.scss'),
      );
      await harness.writeFile('src/app/app.component.scss', "@import './a';");
      await harness.writeFile('src/app/a.scss', '$primary: aqua;\\nh1 { color: $primary; }');

      await harness.executeWithCases([
        async ({ result }) => {
          expect(result?.success).toBe(true);

          harness.expectFile('dist/browser/main.js').content.toContain('color: aqua');

          // Introduce a syntax error
          await harness.writeFile(
            'src/app/a.scss',
            'invalid-invalid-invalid\\nh1 { color: $primary; }',
          );
        },
        async ({ result }) => {
          expect(result?.success).toBe(false);

          // Fix the syntax error
          await harness.writeFile('src/app/a.scss', '$primary: blue;\\nh1 { color: $primary; }');
        },
        ({ result }) => {
          expect(result?.success).toBe(true);

          harness.expectFile('dist/browser/main.js').content.toContain('color: blue');
        },
      ]);
    });

    it('rebuilds component after error on rebuild from deep transitive import with partials', async () => {
      harness.useTarget('build', {
        ...BASE_OPTIONS,
        watch: true,
      });

      await harness.modifyFile('src/app/app.component.ts', (content) =>
        content.replace('app.component.css', 'app.component.scss'),
      );
      await harness.writeFile('src/app/app.component.scss', "@import './intermediary';");
      await harness.writeFile('src/app/_intermediary.scss', "@import './partial';");
      await harness.writeFile('src/app/_partial.scss', '$primary: aqua;\\nh1 { color: $primary; }');

      await harness.executeWithCases([
        async ({ result }) => {
          expect(result?.success).toBe(true);

          harness.expectFile('dist/browser/main.js').content.toContain('color: aqua');

          // Introduce a syntax error deeply
          await harness.writeFile(
            'src/app/_partial.scss',
            'invalid-invalid-invalid\\nh1 { color: $primary; }',
          );
        },
        async ({ result }) => {
          expect(result?.success).toBe(false);

          // Fix the syntax error deeply
          await harness.writeFile(
            'src/app/_partial.scss',
            '$primary: blue;\\nh1 { color: $primary; }',
          );
        },
        ({ result }) => {
          expect(result?.success).toBe(true);

          harness.expectFile('dist/browser/main.js').content.toContain('color: blue');
        },
      ]);
    });
  });
});

describeBuilder<ApplicationBuilderOptions>(
  (options, context) => {
    const externalOptions = { ...options, externalRuntimeStyles: true };

    return buildApplication(externalOptions, context);
  },
  APPLICATION_BUILDER_INFO,
  (harness) => {
    it('keeps the latest external component styles when only one stylesheet changes', async () => {
      harness.useTarget('build', { ...BASE_OPTIONS, watch: true });

      await harness.modifyFile('src/app/app.component.ts', (content) =>
        content.replace("'./app.component.css'", "'./a.css', './b.css'"),
      );
      await harness.writeFile('src/app/a.css', '.a { color: red; }');
      await harness.writeFile('src/app/b.css', '.b { color: red; }');

      const readStyles = () =>
        readdirSync(harness.resolvePath('dist/browser'))
          .filter((name) => name.endsWith('.css'))
          .map((name) => harness.readFile('dist/browser/' + name))
          .join('\n');

      await harness.executeWithCases([
        async ({ result }) => {
          expect(result?.success).toBeTrue();
          expect(readStyles()).toContain('color: red');
          await harness.writeFile('src/app/b.css', '.b { color: blue; }');
        },
        async ({ result }) => {
          expect(result?.success).toBeTrue();
          expect(readStyles()).toContain('color: blue');
          await harness.writeFile('src/app/a.css', '.a { color: green; }');
        },
        ({ result }) => {
          expect(result?.success).toBeTrue();
          const styles = readStyles();
          expect(styles).toContain('color: green');
          expect(styles).toContain('color: blue');
          expect(styles).not.toContain('color: red');
        },
      ]);
    });
  },
);
