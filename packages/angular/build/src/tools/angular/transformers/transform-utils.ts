/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type { Node, Program } from '@oxc-project/types';
import type { MagicString } from 'magic-string';
import type { EcmaScriptModule, Visitor } from 'oxc-parser';

/**
 * Shared per-file state passed to individual Oxc + MagicString Angular transformers.
 */
export interface AngularTransformContext {
  readonly filename: string;
  readonly code: string;
  readonly source: MagicString;
  readonly Visitor: typeof Visitor;
  getModule(): EcmaScriptModule;
  getProgram(): Program;
}

/**
 * Extracts the string value from a string literal or no-substitution template literal,
 * matching TypeScript's `isStringLiteralLike`.
 */
export function getStringLiteralValue(node: Node | null | undefined): string | undefined {
  if (!node) {
    return undefined;
  }

  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }

  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    const quasi = node.quasis[0];

    return quasi?.value.cooked ?? quasi?.value.raw;
  }

  return undefined;
}
