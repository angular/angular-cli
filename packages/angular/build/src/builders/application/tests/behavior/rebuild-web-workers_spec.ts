/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { buildApplication } from '../../index';
import {
  APPLICATION_BUILDER_INFO,
  BASE_OPTIONS,
  describeBuilder,
  expectLog,
  expectNoLog,
} from '../setup';

/**
 * A regular expression used to check if a built worker is correctly referenced in application code.
 */
const REFERENCED_WORKER_REGEXP =
  /new Worker\(new URL\("worker-[A-Z0-9]{8}\.js", import\.meta\.url\)/;

/**
 * A regular expression used to capture the file name of each built worker referenced in application code.
 */
const REFERENCED_WORKER_FILES_REGEXP =
  /new Worker\(new URL\("(worker-[A-Z0-9]{8}\.js)", import\.meta\.url\)/g;

describeBuilder(buildApplication, APPLICATION_BUILDER_INFO, (harness) => {
  describe('Behavior: "Rebuilds when Web Worker files change"', () => {
    it('Recovers from error when directly referenced worker file is changed', async () => {
      harness.useTarget('build', {
        ...BASE_OPTIONS,
        watch: true,
      });

      const workerCodeFile = `
        console.log('WORKER FILE');
      `;

      const errorText = `Expected ";" but found "~"`;

      // Create a worker file
      await harness.writeFile('src/app/worker.ts', workerCodeFile);

      // Create app component that uses the directive
      await harness.writeFile(
        'src/app/app.component.ts',
        `
        import { Component } from '@angular/core'
        @Component({
          selector: 'app-root',
          standalone: false,
          template: '<h1>Worker Test</h1>',
        })
        export class AppComponent {
          worker = new Worker(new URL('./worker', import.meta.url), { type: 'module' });
        }
      `,
      );

      await harness.executeWithCases(
        [
          async ({ result }) => {
            expect(result?.success).toBeTrue();

            // Ensure built worker is referenced in the application code
            harness.expectFile('dist/browser/main.js').content.toMatch(REFERENCED_WORKER_REGEXP);

            // Update the worker file to be invalid syntax
            await harness.writeFile('src/app/worker.ts', `asd;fj$3~kls;kd^(*fjlk;sdj---flk`);
          },
          async ({ result, logs }) => {
            expect(result?.success).toBeFalse();
            expectLog(logs, errorText);

            // Make an unrelated change to verify error cache was updated
            // Should persist error in the next rebuild
            await harness.modifyFile('src/main.ts', (content) => content + '\n');
          },
          async ({ logs }) => {
            expectLog(logs, errorText);

            // Revert the change that caused the error
            // Should remove the error
            await harness.writeFile('src/app/worker.ts', workerCodeFile);
          },
          async ({ result, logs }) => {
            expect(result?.success).toBeTrue();
            expectNoLog(logs, errorText);

            // Make an unrelated change to verify error cache was updated
            // Should continue showing no error
            await harness.modifyFile('src/main.ts', (content) => content + '\n');
          },
          ({ result, logs }) => {
            expect(result?.success).toBeTrue();
            expectNoLog(logs, errorText);

            // Ensure built worker is referenced in the application code
            harness.expectFile('dist/browser/main.js').content.toMatch(REFERENCED_WORKER_REGEXP);
          },
        ],
        { outputLogsOnFailure: false },
      );
    });

    it('Updates every reference when a worker file used by multiple files is changed', async () => {
      harness.useTarget('build', {
        ...BASE_OPTIONS,
        watch: true,
      });

      // Create a worker file
      await harness.writeFile('src/app/worker.ts', `console.log('WORKER FILE');`);

      // Create a second file that uses the same worker as the app component
      await harness.writeFile(
        'src/app/secondary.ts',
        `
        export function createSecondaryWorker(): Worker {
          return new Worker(new URL('./worker', import.meta.url), { type: 'module' });
        }
      `,
      );

      await harness.writeFile(
        'src/app/app.component.ts',
        `
        import { Component } from '@angular/core'
        import { createSecondaryWorker } from './secondary';
        @Component({
          selector: 'app-root',
          standalone: false,
          template: '<h1>Worker Test</h1>',
        })
        export class AppComponent {
          worker = new Worker(new URL('./worker', import.meta.url), { type: 'module' });
          secondaryWorker = createSecondaryWorker();
        }
      `,
      );

      const expectSharedWorkerFile = (): string => {
        const workerFiles = Array.from(
          harness.readFile('dist/browser/main.js').matchAll(REFERENCED_WORKER_FILES_REGEXP),
          (match) => match[1],
        );

        // Both application files should reference the same built worker
        expect(workerFiles.length).toBe(2);
        expect(workerFiles[1]).toBe(workerFiles[0]);
        harness.expectFile(`dist/browser/${workerFiles[0]}`).toExist();

        return workerFiles[0];
      };

      let initialWorkerFile: string | undefined;

      await harness.executeWithCases([
        async ({ result }) => {
          expect(result?.success).toBeTrue();
          initialWorkerFile = expectSharedWorkerFile();

          // Change the worker file which also changes the name of the built worker
          await harness.writeFile('src/app/worker.ts', `console.log('UPDATED WORKER FILE');`);
        },
        ({ result }) => {
          expect(result?.success).toBeTrue();

          // Both application files should now reference the rebuilt worker
          const rebuiltWorkerFile = expectSharedWorkerFile();
          expect(initialWorkerFile).not.toBe(rebuiltWorkerFile);
        },
      ]);
    });
  });
});
