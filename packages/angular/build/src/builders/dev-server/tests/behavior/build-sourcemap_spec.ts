/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { executeDevServer } from '../../index';
import { executeOnceAndFetch } from '../execute-fetch';
import { describeServeBuilder } from '../jasmine-helpers';
import { BASE_OPTIONS, DEV_SERVER_BUILDER_INFO } from '../setup';

describeServeBuilder(executeDevServer, DEV_SERVER_BUILDER_INFO, (harness, setupTarget) => {
  describe('Behavior: "browser builder sourcemaps"', () => {
    beforeEach(async () => {
      await harness.writeFiles({
        // Application code is not needed for these tests
        'src/main.ts': 'console.log("TEST");',
        'src/styles.css': 'body { color: #000 }',
      });
    });

    it('does not add a source map to scripts when "sourceMap" is false', async () => {
      setupTarget(harness, {
        sourceMap: false,
      });

      harness.useTarget('serve', {
        ...BASE_OPTIONS,
      });

      const { result, response } = await executeOnceAndFetch(harness, '/main.js');

      expect(result?.success).toBeTrue();
      expect(await response?.text()).not.toContain('//# sourceMappingURL=');
    });

    it('does not add a source map to global styles when "sourceMap" is false', async () => {
      setupTarget(harness, {
        sourceMap: false,
        styles: ['src/styles.css'],
      });

      harness.useTarget('serve', {
        ...BASE_OPTIONS,
      });

      const { result, response } = await executeOnceAndFetch(harness, '/styles.css');

      expect(result?.success).toBeTrue();
      const text = await response?.text();
      expect(text).toContain('color');
      expect(text).not.toContain('/*# sourceMappingURL=');
    });

    it('adds the build source map to scripts when "sourceMap" is true', async () => {
      setupTarget(harness, {
        sourceMap: true,
      });

      harness.useTarget('serve', {
        ...BASE_OPTIONS,
      });

      const { result, response } = await executeOnceAndFetch(harness, '/main.js');

      expect(result?.success).toBeTrue();
      // Vite's fallback map only lists `main.js`; the build map lists the TypeScript sources.
      const [, base64Map] =
        (await response?.text())?.match(
          /\/\/# sourceMappingURL=data:application\/json;base64,(\S+)/,
        ) ?? [];
      expect(base64Map).toBeDefined();
      const map = JSON.parse(Buffer.from(base64Map, 'base64').toString()) as { sources: string[] };
      expect(map.sources).toContain(jasmine.stringMatching(/main\.ts$/));
    });

    it('adds a source map to global styles when "sourceMap" is true', async () => {
      setupTarget(harness, {
        sourceMap: true,
        styles: ['src/styles.css'],
      });

      harness.useTarget('serve', {
        ...BASE_OPTIONS,
      });

      const { result, response } = await executeOnceAndFetch(harness, '/styles.css');

      expect(result?.success).toBeTrue();
      expect(await response?.text()).toContain('/*# sourceMappingURL=');
    });
  });
});
