/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { buildApplication } from '../../index';
import { APPLICATION_BUILDER_INFO, BASE_OPTIONS, describeBuilder } from '../setup';

describeBuilder(buildApplication, APPLICATION_BUILDER_INFO, (harness) => {
  describe('Option: "fileReplacements"', () => {
    it('should replace JSON files', async () => {
      harness.useTarget('build', {
        ...BASE_OPTIONS,
        fileReplacements: [{ replace: './src/one.json', with: './src/two.json' }],
      });

      await harness.modifyFile('tsconfig.json', (content) => {
        const tsconfig = JSON.parse(content);
        tsconfig.compilerOptions.resolveJsonModule = true;

        return JSON.stringify(tsconfig);
      });

      await harness.writeFile('./src/one.json', '{ "x": 12345 }');
      await harness.writeFile('./src/two.json', '{ "x": 67890 }');
      await harness.writeFile('src/main.ts', 'import { x } from "./one.json";\n console.log(x);');

      const { result } = await harness.executeOnce();
      expect(result?.success).toBe(true);
      harness.expectFile('dist/browser/main.js').content.not.toContain('12345');
      harness.expectFile('dist/browser/main.js').content.toContain('67890');
    });

    it('should replace direct and transitive imports in a web worker', async () => {
      harness.useTarget('build', {
        ...BASE_OPTIONS,
        fileReplacements: [
          { replace: 'src/environment.ts', with: 'src/prod/environment.ts' },
          { replace: 'src/config.ts', with: 'src/config.prod.ts' },
        ],
      });

      await harness.modifyFile('tsconfig.json', (content) => {
        const tsconfig = JSON.parse(content);
        tsconfig.compilerOptions.paths = { '@config': ['./src/config'] };

        return JSON.stringify(tsconfig);
      });
      await harness.writeFiles({
        'src/main.ts': `new Worker(new URL('./app/worker', import.meta.url));`,
        'src/app/worker.ts': `
          import { environment } from '../environment';
          import { config } from './helper';
          console.log(environment, config);
        `,
        'src/app/helper.ts': `export { config } from '@config';`,
        'src/environment.ts': `export const environment = 'original-environment';`,
        'src/prod/environment.ts': `export { environment } from './value';`,
        'src/prod/value.ts': `export const environment = 'replaced-environment';`,
        'src/config.ts': `export const config = 'original-config';`,
        'src/config.prod.ts': `export const config = 'replaced-config';`,
      });

      const { result } = await harness.executeOnce();
      expect(result?.success).toBeTrue();

      const worker = harness.readFile('dist/browser/main.js').match(/worker-[A-Z0-9]{8}\.js/);
      expect(worker).not.toBeNull();
      if (worker) {
        const contents = harness.readFile(`dist/browser/${worker[0]}`);
        expect(contents).toContain('replaced-environment');
        expect(contents).toContain('replaced-config');
        expect(contents).not.toContain('original-environment');
        expect(contents).not.toContain('original-config');
      }
    });
  });
});
