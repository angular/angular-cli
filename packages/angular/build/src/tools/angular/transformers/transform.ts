/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type { DecodedSourceMap } from '@ampproject/remapping';
import type { Program } from '@oxc-project/types';
import { MagicString } from 'magic-string';
import { createRequire } from 'node:module';
import { basename } from 'node:path';
import type { EcmaScriptModule } from 'oxc-parser';
import { loadInputSourceMap, removeSourceMappingURL } from '../../../utils/source-map';
import { applyJitBootstrapTransform, mightContainJitBootstrap } from './jit-bootstrap-transformer';
import {
  type LazyRoutesTransformOptions,
  applyLazyRoutesTransform,
  mightContainLazyRoutes,
} from './lazy-routes-transformer';
import type { AngularTransformContext } from './transform-utils';
import {
  type WebWorkerFileProcessor,
  applyWebWorkerTransform,
  mightContainWebWorker,
} from './web-worker-transformer';

export interface AngularTransformOptions {
  /** Whether `code` has already been transpiled to JavaScript (even if `filename` ends in `.ts`). */
  isJavaScript?: boolean;

  /** Whether to emit or remap an inline base64 sourcemap when edits are made. */
  sourcemap?: boolean;

  /** Whether to replace `platformBrowserDynamic` calls with `platformBrowser` for AOT. */
  replaceBootstrap?: boolean;

  /** Options for the lazy-routes SSR metadata transformer. Omit to skip. */
  lazyRoutes?: LazyRoutesTransformOptions;

  /** Callback for processing web worker entry points. Omit to skip. */
  processWebWorker?: WebWorkerFileProcessor;
}

let localRequire: NodeRequire | undefined;
let oxcParserModule: typeof import('oxc-parser') | undefined;
let remappingFn: typeof import('@ampproject/remapping').default | undefined;

function getOxcParser(): typeof import('oxc-parser') {
  if (!oxcParserModule) {
    localRequire ??= createRequire(__filename);
    oxcParserModule = localRequire('oxc-parser') as typeof import('oxc-parser');
  }

  return oxcParserModule;
}

function getRemapping(): typeof import('@ampproject/remapping').default {
  if (!remappingFn) {
    localRequire ??= createRequire(__filename);
    remappingFn = localRequire(
      '@ampproject/remapping',
    ) as typeof import('@ampproject/remapping').default;
  }

  return remappingFn;
}

/**
 * Runs enabled Angular Oxc + MagicString source transformations in a single parse pass.
 * Returns `code` unchanged (without loading `oxc-parser` or parsing) when no candidate
 * tokens match.
 */
export async function transformAngularCode(
  filename: string,
  code: string,
  options: AngularTransformOptions,
): Promise<string> {
  const checkBootstrap = !!options.replaceBootstrap && mightContainJitBootstrap(code);
  const checkLazyRoutes = !!options.lazyRoutes && mightContainLazyRoutes(code);
  const checkWebWorker = !!options.processWebWorker && mightContainWebWorker(code);
  if (!checkBootstrap && !checkLazyRoutes && !checkWebWorker) {
    return code;
  }

  const inputSourceMap = options.sourcemap ? loadInputSourceMap(filename, code) : undefined;
  const strippedCode = removeSourceMappingURL(code);

  const { parseSync, Visitor, visitorKeys } = getOxcParser();
  const parseResult = parseSync(filename, strippedCode, {
    lang: options.isJavaScript ? 'js' : undefined,
    sourceType: 'unambiguous',
  });
  if (parseResult.errors.length > 0) {
    // Avoid editing a partially recovered AST; leave the code unchanged for downstream
    // tooling (e.g., esbuild) to report the syntax errors.
    // NOTE: If the code is valid for TypeScript/esbuild but rejected by oxc, the enabled
    // transforms are skipped silently. For web workers this means the worker is not bundled
    // and the original URL is emitted, failing only at runtime.
    // TODO: Report a warning (e.g., via `EmitFileResult`) when transforms are skipped here.
    return code;
  }

  const source = new MagicString(strippedCode);

  let moduleInfo: EcmaScriptModule | undefined;
  let program: Program | undefined;
  const context: AngularTransformContext = {
    filename,
    code: strippedCode,
    source,
    Visitor,
    visitorKeys,
    getModule: () => (moduleInfo ??= parseResult.module),
    getProgram: () => (program ??= parseResult.program),
  };

  if (checkBootstrap) {
    applyJitBootstrapTransform(context);
  }

  const asyncTransforms: Promise<void>[] = [];
  if (checkLazyRoutes && options.lazyRoutes) {
    asyncTransforms.push(applyLazyRoutesTransform(context, options.lazyRoutes));
  }
  if (checkWebWorker && options.processWebWorker) {
    asyncTransforms.push(applyWebWorkerTransform(context, options.processWebWorker));
  }
  if (asyncTransforms.length > 0) {
    await Promise.all(asyncTransforms);
  }

  if (!source.hasChanged()) {
    return code;
  }

  let output = source.toString();
  if (options.sourcemap) {
    const sourceName = basename(filename);
    let serializedMap: string;
    if (inputSourceMap) {
      const rawMap = source.generateDecodedMap({
        hires: 'boundary',
        file: sourceName,
        source: sourceName,
      });
      const remapping = getRemapping();
      serializedMap = remapping(
        [{ ...rawMap, version: 3 } satisfies DecodedSourceMap, inputSourceMap],
        () => null,
      ).toString();
    } else {
      serializedMap = source
        .generateMap({
          hires: 'boundary',
          file: sourceName,
          source: sourceName,
          includeContent: true,
        })
        .toString();
    }

    const base64Map = Buffer.from(serializedMap).toString('base64');
    const separator = output.endsWith('\n') ? '' : '\n';
    output += `${separator}//# sourceMappingURL=data:application/json;charset=utf-8;base64,${base64Map}`;
  }

  return output;
}
