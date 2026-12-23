/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type { DecodedSourceMap } from '@ampproject/remapping';
import type { Program } from '@oxc-project/types';
import type { PartialMessage, PartialNote } from 'esbuild';
import { MagicString } from 'magic-string';
import { createRequire } from 'node:module';
import { basename } from 'node:path';
import type { EcmaScriptModule, OxcError } from 'oxc-parser';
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

  /**
   * Callback invoked with a warning when the enabled transforms are skipped because `oxc-parser`
   * fails to parse the code.
   */
  onParseFailure?: (warning: PartialMessage) => void;
}

/** Maximum number of characters of an offending line included in a parse error note. */
const MAX_EXCERPT_LENGTH = 80;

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
    options.onParseFailure?.(
      createParseFailureWarning(filename, strippedCode, parseResult.errors, {
        bootstrap: checkBootstrap,
        lazyRoutes: checkLazyRoutes,
        webWorker: checkWebWorker,
      }),
    );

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

/**
 * Creates the warning for transforms that were skipped because `code` could not be parsed. The
 * notes contain each parse error, the effect of each skipped transform, and how to proceed.
 */
function createParseFailureWarning(
  filename: string,
  code: string,
  errors: readonly OxcError[],
  skipped: { bootstrap: boolean; lazyRoutes: boolean; webWorker: boolean },
): PartialMessage {
  const names: string[] = [];
  const notes: PartialNote[] = errors.map((error) => createParseErrorNote(code, error));
  if (skipped.bootstrap) {
    names.push('JIT bootstrap');
    notes.push({
      text:
        'Any `platformBrowserDynamic` calls in the file are not replaced with `platformBrowser`, ' +
        'which keeps the JIT platform in the output.',
    });
  }
  if (skipped.lazyRoutes) {
    names.push('lazy routes');
    notes.push({
      text:
        'Any lazy-loaded routes in the file are missing the metadata used to preload their ' +
        'chunks in server-rendered pages.',
    });
  }
  if (skipped.webWorker) {
    names.push('web worker');
    notes.push({
      text: 'Any web workers created in the file are not bundled and will fail to load at runtime.',
    });
  }
  notes.push({
    text:
      'If the code is otherwise valid, please consider reporting this at ' +
      'https://github.com/angular/angular-cli/issues',
  });

  return {
    text:
      `Skipped Angular source transforms (${names.join(', ')}) because the compiled output ` +
      'of the file could not be parsed.',
    // Offsets within the compiled output do not map to the original file.
    location: { file: filename },
    notes,
  };
}

/**
 * Creates a note for a parse error that includes the offending line of `code` when available.
 * The line is added to the note text instead of an esbuild `location` since the error offsets
 * refer to the compiled output and would be reported as a position within the original file.
 */
function createParseErrorNote(code: string, error: OxcError): PartialNote {
  const text = error.helpMessage ? `${error.message}\n${error.helpMessage}` : error.message;
  const position = error.labels[0]?.start;
  if (position === undefined) {
    return { text };
  }

  const lineStart = code.lastIndexOf('\n', position - 1) + 1;
  const lineEnd = code.indexOf('\n', position);
  const line = code.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
  // Tabs are replaced with spaces to keep the marker aligned with the offending column.
  let excerpt = line.trim().replaceAll('\t', ' ');
  if (!excerpt) {
    return { text };
  }

  let column = Math.min(
    excerpt.length,
    Math.max(0, position - lineStart - (line.length - line.trimStart().length)),
  );
  if (excerpt.length > MAX_EXCERPT_LENGTH) {
    // Only show the part of a long line that surrounds the error.
    const start = Math.max(
      0,
      Math.min(column - MAX_EXCERPT_LENGTH / 2, excerpt.length - MAX_EXCERPT_LENGTH),
    );
    const end = start + MAX_EXCERPT_LENGTH;
    excerpt =
      (start > 0 ? '...' : '') + excerpt.slice(start, end) + (end < excerpt.length ? '...' : '');
    column -= start > 0 ? start - 3 : 0;
  }

  return { text: `${text}\n\n    ${excerpt}\n    ${' '.repeat(column)}^` };
}
