/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import assert from 'node:assert';
import { createHash } from 'node:crypto';
import path from 'node:path';
import {
  BuildOutputFile,
  BuildOutputFileType,
  InitialFileRecord,
} from '../../tools/esbuild/bundler-files';
import { IndexHtmlGenerator } from '../../utils/index-file/index-html-generator';
import { NormalizedApplicationBuildOptions } from './options';

/**
 * The maximum number of module preload link elements that should be added for
 * initial scripts.
 */
const MODULE_PRELOAD_MAX = 10;

export async function generateIndexHtml(
  initialFiles: Map<string, InitialFileRecord>,
  outputFiles: BuildOutputFile[],
  buildOptions: NormalizedApplicationBuildOptions,
  lang?: string,
): Promise<{
  csrContent: string;
  ssrContent?: string;
  warnings: string[];
  errors: string[];
  chunksIntegrity?: ReadonlyMap<string, string>;
  browserChunkIntegrity?: ReadonlyMap<string, string>;
}> {
  // Analyze metafile for initial link-based hints.
  // Skip if the internal externalPackages option is enabled since this option requires
  // dev server cooperation to properly resolve and fetch imports.
  const hints = [];
  const {
    indexHtmlOptions,
    externalPackages,
    optimizationOptions,
    crossOrigin,
    subresourceIntegrity,
    baseHref,
  } = buildOptions;

  assert(indexHtmlOptions, 'indexHtmlOptions cannot be undefined.');

  if (!externalPackages && indexHtmlOptions.preloadInitial) {
    const modulePreloads = [];
    for (const [key, value] of initialFiles) {
      if (value.entrypoint || value.serverFile) {
        // Entry points are already referenced in the HTML
        continue;
      }

      if (value.type === 'script') {
        modulePreloads.push({ url: key, mode: 'modulepreload' as const, depth: value.depth });
      } else if (value.type === 'style') {
        // Provide an "as" value of "style" to ensure external URLs which may not have a
        // file extension are treated as stylesheets.
        hints.push({ url: key, mode: 'preload' as const, as: 'style' });
      }
    }

    // Limit the number of module preloads with smallest depth given priority
    modulePreloads.sort((a, b) => a.depth - b.depth);
    hints.push(...modulePreloads.slice(0, MODULE_PRELOAD_MAX));
  }

  /** Virtual output path to support reading in-memory files. */
  const browserOutputFiles = outputFiles.filter(({ type }) => type === BuildOutputFileType.Browser);
  const virtualOutputPath = '/';
  const readAsset = async function (filePath: string): Promise<string> {
    // Remove leading directory separator
    const relativefilePath = path.relative(virtualOutputPath, filePath);
    const file = browserOutputFiles.find((file) => file.path === relativefilePath);
    if (file) {
      return file.text;
    }

    throw new Error(`Output file does not exist: ${relativefilePath}`);
  };

  // When SRI is enabled, hash every browser JavaScript output once and derive both
  // the import map entries and the complete browser chunk integrity map used by the
  // server manifest to look up preload integrity.
  let chunksIntegrity: ReadonlyMap<string, string> | undefined;
  let browserChunkIntegrity: ReadonlyMap<string, string> | undefined;
  if (subresourceIntegrity) {
    const importMapIntegrity = new Map<string, string>();
    const allBrowserChunkIntegrity = new Map<string, string>();
    // Entry points and module preload hints carry their own integrity attribute. Any other
    // initial chunk (e.g. beyond the module preload limit) is only covered by the import map.
    const hinted = new Set(hints.map(({ url }) => url));
    for (const file of browserOutputFiles) {
      if (!file.path.endsWith('.js')) {
        continue;
      }
      const hash = createHash('sha384').update(file.contents).digest('base64');
      const integrity = 'sha384-' + hash;
      allBrowserChunkIntegrity.set(file.path, integrity);
      if (initialFiles.get(file.path)?.entrypoint || hinted.has(file.path)) {
        continue;
      }
      importMapIntegrity.set(file.path, integrity);
    }
    chunksIntegrity = importMapIntegrity;
    browserChunkIntegrity = allBrowserChunkIntegrity;
  }

  // Create an index HTML generator that reads from the in-memory output files
  const indexHtmlGenerator = new IndexHtmlGenerator({
    indexPath: indexHtmlOptions.input,
    entrypoints: indexHtmlOptions.insertionOrder,
    sri: subresourceIntegrity,
    optimization: optimizationOptions,
    crossOrigin: crossOrigin,
    deployUrl: buildOptions.publicPath,
    postTransform: indexHtmlOptions.transformer,
    outputPath: virtualOutputPath,
    generateDedicatedSSRContent: !!(
      buildOptions.ssrOptions ||
      buildOptions.prerenderOptions ||
      buildOptions.appShellOptions
    ),
    autoCsp: buildOptions.security.autoCsp,
    chunksIntegrity,
  });

  indexHtmlGenerator.readAsset = readAsset;

  const result = await indexHtmlGenerator.process({
    baseHref,
    lang,
    files: [...initialFiles]
      .filter(([, file]) => !file.serverFile)
      .map(([file, record]) => ({
        name: record.name ?? '',
        file,
        extension: path.extname(file),
      })),
    hints,
  });

  return { ...result, chunksIntegrity, browserChunkIntegrity };
}
