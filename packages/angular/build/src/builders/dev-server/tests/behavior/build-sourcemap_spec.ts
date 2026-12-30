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

function getInlineSourceMap(content: string | undefined): { sources: string[] } | undefined {
  const [, base64Map] =
    content?.match(/\/\/# sourceMappingURL=data:application\/json;base64,(\S+)/) ?? [];

  return base64Map ? JSON.parse(Buffer.from(base64Map, 'base64').toString()) : undefined;
}

describeServeBuilder(executeDevServer, DEV_SERVER_BUILDER_INFO, (harness, setupTarget) => {
  describe('Behavior: "browser builder sourcemaps"', () => {
    beforeEach(async () => {
      await harness.writeFiles({
        // Application code is not needed for these tests
        'src/main.ts': 'console.log("TEST");',
        'src/styles.css': 'body { color: #000 }',
        'src/vite.css': 'body { color: #fff }',
      });
    });

    // Global stylesheets are served directly from the build output. A stylesheet imported from
    // outside of the build output is processed by Vite's CSS pipeline instead.
    function fetchViteStylesheet() {
      return executeOnceAndFetch(harness, `/@fs/${harness.resolvePath('src/vite.css')}?import`);
    }

    it('does not add a source map to scripts when "sourceMap" is false', async () => {
      setupTarget(harness, {
        sourceMap: false,
      });

      harness.useTarget('serve', {
        ...BASE_OPTIONS,
      });

      const { result, content } = await executeOnceAndFetch(harness, '/main.js');

      expect(result?.success).toBeTrue();
      expect(content).toContain('TEST');
      expect(content).not.toContain('//# sourceMappingURL=');
    });

    it('does not add a source map to global styles when "sourceMap" is false', async () => {
      setupTarget(harness, {
        sourceMap: false,
        styles: ['src/styles.css'],
      });

      harness.useTarget('serve', {
        ...BASE_OPTIONS,
      });

      const { result, content } = await executeOnceAndFetch(harness, '/styles.css');

      expect(result?.success).toBeTrue();
      expect(content).toContain('color');
      expect(content).not.toContain('/*# sourceMappingURL=');
    });

    it('adds the build source map to scripts when "sourceMap" is true', async () => {
      setupTarget(harness, {
        sourceMap: true,
      });

      harness.useTarget('serve', {
        ...BASE_OPTIONS,
      });

      const { result, content } = await executeOnceAndFetch(harness, '/main.js');

      expect(result?.success).toBeTrue();
      expect(content).toContain('TEST');
      // Vite's fallback map only lists `main.js`; the build map lists the TypeScript sources.
      expect(getInlineSourceMap(content)?.sources).toContain(jasmine.stringMatching(/main\.ts$/));
    });

    it('adds a source map to global styles when "sourceMap" is true', async () => {
      setupTarget(harness, {
        sourceMap: true,
        styles: ['src/styles.css'],
      });

      harness.useTarget('serve', {
        ...BASE_OPTIONS,
      });

      const { result, content } = await executeOnceAndFetch(harness, '/styles.css');

      expect(result?.success).toBeTrue();
      expect(content).toContain('color');
      expect(content).toContain('/*# sourceMappingURL=');
    });

    it('does not add a source map to scripts when "sourceMap.scripts" is false', async () => {
      setupTarget(harness, {
        sourceMap: { scripts: false, styles: true },
      });

      harness.useTarget('serve', {
        ...BASE_OPTIONS,
      });

      const { result, content } = await executeOnceAndFetch(harness, '/main.js');

      expect(result?.success).toBeTrue();
      expect(content).toContain('TEST');
      expect(content).not.toContain('//# sourceMappingURL=');
    });

    it('adds a source map to Vite processed styles when "sourceMap.styles" is true', async () => {
      setupTarget(harness, {
        sourceMap: { scripts: false, styles: true },
        // Allows Vite to serve the file
        assets: ['src/vite.css'],
      });

      harness.useTarget('serve', {
        ...BASE_OPTIONS,
      });

      const { result, content } = await fetchViteStylesheet();

      expect(result?.success).toBeTrue();
      expect(content).toContain('__vite__updateStyle');
      expect(content).toContain('/*# sourceMappingURL=');
    });

    it('adds the build source map to scripts when "sourceMap.scripts" is true', async () => {
      setupTarget(harness, {
        sourceMap: { scripts: true, styles: false },
      });

      harness.useTarget('serve', {
        ...BASE_OPTIONS,
      });

      const { result, content } = await executeOnceAndFetch(harness, '/main.js');

      expect(result?.success).toBeTrue();
      expect(content).toContain('TEST');
      expect(getInlineSourceMap(content)?.sources).toContain(jasmine.stringMatching(/main\.ts$/));
    });

    it('does not add a source map to Vite processed styles when "sourceMap.styles" is false', async () => {
      setupTarget(harness, {
        sourceMap: { scripts: true, styles: false },
        // Allows Vite to serve the file
        assets: ['src/vite.css'],
      });

      harness.useTarget('serve', {
        ...BASE_OPTIONS,
      });

      const { result, content } = await fetchViteStylesheet();

      expect(result?.success).toBeTrue();
      expect(content).toContain('__vite__updateStyle');
      expect(content).not.toContain('/*# sourceMappingURL=');
    });
  });
});
