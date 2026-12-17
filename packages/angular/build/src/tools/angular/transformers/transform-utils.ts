/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type { Node, Program } from '@oxc-project/types';
import type { MagicString } from 'magic-string';
import type { EcmaScriptModule, Visitor, visitorKeys } from 'oxc-parser';

/**
 * Shared per-file state passed to individual Oxc + MagicString Angular transformers.
 */
export interface AngularTransformContext {
  readonly filename: string;
  readonly code: string;
  readonly source: MagicString;
  readonly Visitor: typeof Visitor;
  readonly visitorKeys: typeof visitorKeys;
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

/**
 * Prepends `statement` to the top of `source`, placing it after a leading shebang line if present.
 */
export function prependStatement(code: string, source: MagicString, statement: string): void {
  if (code.startsWith('#!')) {
    const newlineIndex = code.indexOf('\n');
    if (newlineIndex === -1) {
      source.append(`\n${statement}`);
    } else {
      source.prependLeft(newlineIndex + 1, statement);
    }
  } else {
    source.prepend(statement);
  }
}
