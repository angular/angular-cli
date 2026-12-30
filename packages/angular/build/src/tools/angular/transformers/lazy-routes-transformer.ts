/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type {
  Expression,
  ObjectExpression,
  ObjectProperty,
  ObjectPropertyKind,
} from '@oxc-project/types';
import { relative } from 'node:path/posix';
import { type AngularTransformContext, getStringLiteralValue } from './transform-utils';

/**
 * Resolves a dynamic import module specifier relative to `containingFile` to a POSIX-normalized
 * file path, or `undefined` if the module cannot be resolved.
 */
export type ResolveModuleFn = (
  specifier: string,
  containingFile: string,
) => string | undefined | Promise<string | undefined>;

/**
 * Options for applying the lazy-routes SSR metadata transformation.
 */
export interface LazyRoutesTransformOptions {
  /** POSIX-normalized base path used to compute the relative `ɵentryName`. */
  basePath: string;

  /** Resolves a module specifier relative to the importing file. */
  resolveModule: ResolveModuleFn;
}

/**
 * Fast-path check for whether source code may contain `loadComponent` or `loadChildren`.
 */
export function mightContainLazyRoutes(code: string): boolean {
  return code.includes('loadC');
}

/**
 * Appends a `ɵentryName` SSR metadata spread property to lazy-loaded route object literals
 * containing `loadComponent` or `loadChildren` with a statically analyzable dynamic `import()`.
 *
 * @example
 * **Before:**
 * ```ts
 * const routes: Routes = [
 *   {
 *     path: 'lazy',
 *     loadChildren: () => import('./lazy/lazy.module').then(m => m.LazyModule)
 *   }
 * ];
 * ```
 *
 * **After:**
 * ```ts
 * const routes: Routes = [
 *   {
 *     path: 'lazy',
 *     loadChildren: () => import('./lazy/lazy.module').then(m => m.LazyModule),
 *     ...(typeof ngServerMode !== "undefined" && ngServerMode ? { ɵentryName: "lazy/lazy.module.ts" } : {})
 *   }
 * ];
 * ```
 */
export async function applyLazyRoutesTransform(
  context: AngularTransformContext,
  options: LazyRoutesTransformOptions,
): Promise<void> {
  if (context.getModule().dynamicImports.length === 0) {
    return;
  }

  const pending: { specifier: string; insertPos: number }[] = [];
  const visitor = new context.Visitor({
    ObjectExpression(node) {
      const loadProperty = getLoadComponentOrChildrenProperty(node);
      if (!loadProperty) {
        return;
      }

      const specifier = getImportSpecifier(loadProperty.value);
      if (specifier === undefined) {
        return;
      }

      const lastProperty = node.properties[node.properties.length - 1];
      pending.push({ specifier, insertPos: lastProperty.end });
    },
  });

  visitor.visit(context.getProgram());
  if (pending.length === 0) {
    return;
  }

  const resolvedPaths = await Promise.all(
    pending.map(({ specifier }) => options.resolveModule(specifier, context.filename)),
  );
  for (let i = 0; i < pending.length; i++) {
    const resolvedPath = resolvedPaths[i];
    if (!resolvedPath) {
      continue;
    }

    const resolvedRelativePath = relative(options.basePath, resolvedPath);
    context.source.appendRight(
      pending[i].insertPos,
      `, ...(typeof ngServerMode !== "undefined" && ngServerMode ? { ɵentryName: ${JSON.stringify(resolvedRelativePath)} } : {})`,
    );
  }
}

/**
 * Retrieves the `loadComponent` or `loadChildren` property from a route object literal.
 */
function getLoadComponentOrChildrenProperty(node: ObjectExpression): ObjectProperty | undefined {
  for (const prop of node.properties) {
    if (
      !isInitProperty(prop) ||
      prop.shorthand ||
      prop.computed ||
      prop.key.type !== 'Identifier'
    ) {
      continue;
    }

    if (prop.key.name === 'loadComponent' || prop.key.name === 'loadChildren') {
      return prop;
    }
  }

  return undefined;
}

/**
 * Determines whether an object literal member is a plain `key: value` property
 * (excluding spreads, methods, getters, and setters).
 */
function isInitProperty(prop: ObjectPropertyKind): prop is ObjectProperty {
  return prop.type === 'Property' && prop.kind === 'init' && !prop.method;
}

/**
 * Extracts the string literal specifier from an arrow function or function expression returning
 * `import('...')` or `import('...').then(...)`.
 */
function getImportSpecifier(loadFunction: Expression): string | undefined {
  let target: Expression | null | undefined;

  if (loadFunction.type === 'ArrowFunctionExpression') {
    if (loadFunction.body.type === 'BlockStatement') {
      const firstStatement = loadFunction.body.body[0];
      if (firstStatement?.type === 'ReturnStatement') {
        target = firstStatement.argument;
      }
    } else {
      target = loadFunction.body;
    }
  } else if (loadFunction.type === 'FunctionExpression') {
    const returnStatement = loadFunction.body?.body.find(
      (statement) => statement.type === 'ReturnStatement',
    );
    target = returnStatement?.argument;
  }

  if (!target) {
    return undefined;
  }

  if (target.type === 'ImportExpression') {
    return getStringLiteralValue(target.source);
  }

  if (
    target.type === 'CallExpression' &&
    !target.optional &&
    target.callee.type === 'MemberExpression' &&
    !target.callee.computed &&
    !target.callee.optional &&
    target.callee.property.type === 'Identifier' &&
    target.callee.property.name === 'then' &&
    target.callee.object.type === 'ImportExpression'
  ) {
    return getStringLiteralValue(target.callee.object.source);
  }

  return undefined;
}
