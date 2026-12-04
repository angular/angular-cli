/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { isJavascriptMimeType } from '../../../../utils/index-file/auto-csp';
import { htmlRewritingStream } from '../../../../utils/index-file/html-rewriting-stream';
import { buildApplication } from '../../index';
import { OutputHashing, OutputMode } from '../../schema';
import {
  APPLICATION_BUILDER_INFO,
  BASE_OPTIONS,
  describeBuilder,
  lazyModuleFiles,
  lazyModuleFnImport,
} from '../setup';

interface IndexHtmlInlineContent {
  externalScripts: string[];
  externalStylesheets: string[];
  inlineScripts: string[];
  executableInlineScripts: string[];
  inlineStyles: number;
  inlineStyleAttributes: string[];
  inlineEventHandlers: string[];
  cspMetaTags: string[];
}

function isExecutableOrImportMapScriptType(scriptType: string | undefined): boolean {
  if (!scriptType) {
    return true;
  }

  const normalized = scriptType.trim().toLowerCase();

  return normalized === 'module' || normalized === 'importmap' || isJavascriptMimeType(normalized);
}

async function inspectIndexHtml(html: string): Promise<IndexHtmlInlineContent> {
  const { rewriter, transformedContent } = await htmlRewritingStream(html);
  const externalScripts: string[] = [];
  const externalStylesheets: string[] = [];
  const inlineScripts: string[] = [];
  const executableInlineScripts: string[] = [];
  let inlineStyles = 0;
  const inlineStyleAttributes: string[] = [];
  const inlineEventHandlers: string[] = [];
  const cspMetaTags: string[] = [];

  rewriter.on('startTag', (tag) => {
    if (tag.tagName === 'script') {
      const src = tag.attrs.find((attr) => attr.name === 'src')?.value;
      if (src) {
        externalScripts.push(src);
      } else {
        const type = tag.attrs.find((attr) => attr.name === 'type')?.value;
        const descriptor = type ? `<script type="${type}">` : '<script>';
        inlineScripts.push(descriptor);
        if (isExecutableOrImportMapScriptType(type)) {
          executableInlineScripts.push(descriptor);
        }
      }
    } else if (tag.tagName === 'link') {
      const rel = tag.attrs
        .find((attr) => attr.name === 'rel')
        ?.value.trim()
        .toLowerCase();
      const href = tag.attrs.find((attr) => attr.name === 'href')?.value;
      if (rel === 'stylesheet' && href) {
        externalStylesheets.push(href);
      }
    } else if (tag.tagName === 'style') {
      inlineStyles++;
    } else if (tag.tagName === 'meta') {
      const httpEquiv = tag.attrs
        .find((attr) => attr.name === 'http-equiv')
        ?.value.trim()
        .toLowerCase();
      if (
        httpEquiv === 'content-security-policy' ||
        httpEquiv === 'content-security-policy-report-only'
      ) {
        cspMetaTags.push(httpEquiv);
      }
    }

    for (const attr of tag.attrs) {
      if (attr.name === 'style') {
        inlineStyleAttributes.push(`${tag.tagName}[style]`);
      } else if (/^on/i.test(attr.name)) {
        inlineEventHandlers.push(`${tag.tagName}[${attr.name}]`);
      }
    }

    rewriter.emitStartTag(tag);
  });

  await transformedContent();

  return {
    externalScripts,
    externalStylesheets,
    inlineScripts,
    executableInlineScripts,
    inlineStyles,
    inlineStyleAttributes,
    inlineEventHandlers,
    cspMetaTags,
  };
}

async function expectExternalOnlyIndexHtml(indexHtml: string): Promise<void> {
  const inspected = await inspectIndexHtml(indexHtml);

  expect(inspected.externalScripts.length)
    .withContext('expected external script tags in index.html')
    .toBeGreaterThan(0);
  expect(inspected.externalStylesheets.length)
    .withContext('expected external stylesheet links in index.html')
    .toBeGreaterThan(0);
  expect(inspected.inlineScripts).withContext('unexpected inline <script> tags').toEqual([]);
  expect(inspected.inlineStyles).withContext('unexpected inline <style> tags').toBe(0);
  expect(inspected.inlineStyleAttributes)
    .withContext('unexpected inline style attributes')
    .toEqual([]);
  expect(inspected.inlineEventHandlers)
    .withContext('unexpected inline event handler attributes')
    .toEqual([]);
  expect(inspected.cspMetaTags).withContext('unexpected CSP <meta> tags').toEqual([]);
}

describeBuilder(buildApplication, APPLICATION_BUILDER_INFO, (harness) => {
  describe('Behavior: "CSP without inline scripts or styles"', () => {
    beforeEach(async () => {
      await harness.writeFile('src/styles.css', 'body { color: #000; }');
      await harness.writeFile('src/global-script.js', 'console.log("global");');
      await harness.writeFiles(lazyModuleFiles);
      await harness.writeFiles(lazyModuleFnImport);
    });

    it('should not emit inline scripts, inline styles, event handlers, or CSP meta tags in an optimized CSR build', async () => {
      harness.useTarget('build', {
        ...BASE_OPTIONS,
        index: {
          input: 'src/index.html',
          preloadInitial: true,
        },
        baseHref: '/app/',
        polyfills: ['zone.js'],
        scripts: ['src/global-script.js'],
        styles: ['src/styles.css'],
        sourceMap: { scripts: true },
        outputHashing: OutputHashing.All,
        optimization: {
          scripts: true,
          styles: {
            minify: true,
            inlineCritical: false,
          },
          fonts: false,
        },
        subresourceIntegrity: false,
      });

      const { result } = await harness.executeOnce();
      expect(result?.success).toBeTrue();

      await expectExternalOnlyIndexHtml(harness.readFile('dist/browser/index.html'));
    });

    it('should not emit inline scripts, inline styles, event handlers, or CSP meta tags when optimization is disabled', async () => {
      harness.useTarget('build', {
        ...BASE_OPTIONS,
        styles: ['src/styles.css'],
        optimization: false,
        subresourceIntegrity: false,
      });

      const { result } = await harness.executeOnce();
      expect(result?.success).toBeTrue();

      await expectExternalOnlyIndexHtml(harness.readFile('dist/browser/index.html'));
    });

    it('should not emit executable inline scripts, event handlers, or CSP meta tags in a static prerendered build without event replay', async () => {
      await harness.writeFile('src/app/app.component.html', '<router-outlet></router-outlet>');
      await harness.modifyFile('src/tsconfig.app.json', (content) => {
        const tsConfig = JSON.parse(content);
        tsConfig.files ??= [];
        tsConfig.files.push('main.server.ts');

        return JSON.stringify(tsConfig);
      });

      harness.useTarget('build', {
        ...BASE_OPTIONS,
        server: 'src/main.server.ts',
        outputMode: OutputMode.Static,
        polyfills: ['zone.js'],
        styles: ['src/styles.css'],
        outputHashing: OutputHashing.All,
        optimization: {
          scripts: true,
          styles: {
            minify: true,
            inlineCritical: false,
          },
          fonts: false,
        },
        subresourceIntegrity: false,
      });

      const { result } = await harness.executeOnce();
      expect(result?.success).toBeTrue();
      harness.expectDirectory('dist/server').toNotExist();

      for (const htmlPath of ['dist/browser/index.csr.html', 'dist/browser/lazy/index.html']) {
        const inspected = await inspectIndexHtml(harness.readFile(htmlPath));
        expect(inspected.externalScripts.length)
          .withContext(`expected external script tags in ${htmlPath}`)
          .toBeGreaterThan(0);
        expect(inspected.externalStylesheets.length)
          .withContext(`expected external stylesheet links in ${htmlPath}`)
          .toBeGreaterThan(0);
        expect(inspected.executableInlineScripts)
          .withContext(`unexpected executable inline <script> tags in ${htmlPath}`)
          .toEqual([]);
        expect(inspected.inlineEventHandlers)
          .withContext(`unexpected inline event handler attributes in ${htmlPath}`)
          .toEqual([]);
        expect(inspected.cspMetaTags)
          .withContext(`unexpected CSP <meta> tags in ${htmlPath}`)
          .toEqual([]);
      }
    });
  });
});
