/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { type AngularTransformContext, getStringLiteralValue } from './transform-utils';

/**
 * Callback that processes a discovered web worker entry point and returns the replacement
 * specifier to emit (or the original `file` if it should remain unchanged).
 */
export type WebWorkerFileProcessor = (file: string, importer: string) => string | Promise<string>;

/**
 * Fast-path check for whether source code may contain a `Worker` or `SharedWorker` instantiation
 * referencing `import.meta.url`.
 */
export function mightContainWebWorker(code: string): boolean {
  return code.includes('Worker') && code.includes('import.meta');
}

/**
 * Processes `Worker` and `SharedWorker` entry points referencing `new URL(..., import.meta.url)`
 * and rewrites their URL string arguments to the bundled worker path returned by `fileProcessor`.
 * Unsupported worker expressions are left in their original form.
 */
export async function applyWebWorkerTransform(
  context: AngularTransformContext,
  fileProcessor: WebWorkerFileProcessor,
): Promise<void> {
  if (context.getModule().importMetas.length === 0) {
    return;
  }

  const pending: {
    filePath: string;
    fileStart: number;
    fileEnd: number;
    appendOptionsPos?: number;
  }[] = [];
  const visitor = new context.Visitor({
    NewExpression(node) {
      // Check if the node is a valid new expression for a Worker or SharedWorker.
      // TODO: Add global scope check
      if (
        node.callee.type !== 'Identifier' ||
        (node.callee.name !== 'Worker' && node.callee.name !== 'SharedWorker')
      ) {
        return;
      }

      // Worker should have at least one argument and no more than two.
      if (node.arguments.length < 1 || node.arguments.length > 2) {
        return;
      }

      // First argument must be a `new URL(...)` expression (excludes spread arguments).
      // TODO: Add global scope check
      const workerUrlNode = node.arguments[0];
      if (
        workerUrlNode.type !== 'NewExpression' ||
        workerUrlNode.callee.type !== 'Identifier' ||
        workerUrlNode.callee.name !== 'URL' ||
        workerUrlNode.arguments.length !== 2
      ) {
        return;
      }

      // URL arguments must be a string literal (or no-substitution template literal) and `import.meta.url`.
      const fileArg = workerUrlNode.arguments[0];
      const filePath = getStringLiteralValue(fileArg);
      if (filePath === undefined) {
        return;
      }

      const baseArg = workerUrlNode.arguments[1];
      if (
        baseArg.type !== 'MemberExpression' ||
        baseArg.computed ||
        baseArg.optional ||
        baseArg.object.type !== 'MetaProperty' ||
        baseArg.object.meta.name !== 'import' ||
        baseArg.object.property.name !== 'meta' ||
        baseArg.property.type !== 'Identifier' ||
        baseArg.property.name !== 'url'
      ) {
        return;
      }

      pending.push({
        filePath,
        fileStart: fileArg.start,
        fileEnd: fileArg.end,
        appendOptionsPos: node.arguments.length === 1 ? workerUrlNode.end : undefined,
      });
    },
  });

  visitor.visit(context.getProgram());
  if (pending.length === 0) {
    return;
  }

  const replacements = await Promise.all(
    pending.map(({ filePath }) => fileProcessor(filePath, context.filename)),
  );
  for (let i = 0; i < pending.length; i++) {
    const entry = pending[i];
    const replacementPath = replacements[i];
    if (replacementPath === entry.filePath) {
      continue;
    }

    context.source.overwrite(entry.fileStart, entry.fileEnd, JSON.stringify(replacementPath));
    if (entry.appendOptionsPos !== undefined) {
      // Insert after the URL argument (before any trailing comma or comment) so the default
      // module options object remains valid syntax.
      context.source.appendRight(entry.appendOptionsPos, ', { type: "module" }');
    }
  }
}
