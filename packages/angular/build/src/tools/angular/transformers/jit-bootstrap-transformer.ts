/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type {
  ArrowFunctionExpression,
  Directive,
  Function as FunctionNode,
  IdentifierReference,
  ImportDeclaration,
  ImportDefaultSpecifier,
  ImportNamespaceSpecifier,
  ImportSpecifier,
  Node,
  ParamPattern,
  Statement,
} from '@oxc-project/types';
import { type AngularTransformContext, prependStatement } from './transform-utils';

/**
 * The name of the Angular platform that should be replaced within
 * bootstrap call expressions to support AOT.
 */
const PLATFORM_BROWSER_DYNAMIC_NAME = 'platformBrowserDynamic';
const BOOTSTRAP_NAMESPACE_PREFIX = '__NgCli_bootstrap_';

type ImportBindingSpecifier = ImportDefaultSpecifier | ImportNamespaceSpecifier | ImportSpecifier;

/**
 * Fast-path check for whether source code may contain `platformBrowserDynamic`.
 */
export function mightContainJitBootstrap(code: string): boolean {
  return code.includes(PLATFORM_BROWSER_DYNAMIC_NAME);
}

interface ReferenceSearchState {
  readonly callTargets: IdentifierReference[];
  readonly visitorKeys: AngularTransformContext['visitorKeys'];
  hasRemainingReference: boolean;
}

/**
 * Replaces unshadowed `platformBrowserDynamic(...)` calls with a namespace import of
 * `platformBrowser` from `@angular/platform-browser`, and removes any `platformBrowserDynamic`
 * import specifier(s) when no remaining runtime reference exists.
 *
 * Runs post-emit so TypeScript (when `useTypeScriptTranspilation` is enabled) or esbuild (under
 * `isolatedModules`) handles type-only import elision for all other specifiers in the file.
 */
export function applyJitBootstrapTransform(context: AngularTransformContext): void {
  const program = context.getProgram();
  const { code, source, visitorKeys } = context;

  // A top-level non-import declaration shadows `platformBrowserDynamic` across the entire module.
  if (
    hasLexicalBindingInStatements(program.body, PLATFORM_BROWSER_DYNAMIC_NAME) ||
    hasVarBindingInStatements(program.body, PLATFORM_BROWSER_DYNAMIC_NAME)
  ) {
    return;
  }

  const state: ReferenceSearchState = {
    callTargets: [],
    visitorKeys,
    hasRemainingReference: false,
  };
  visitStatements(state, program.body);

  if (state.callTargets.length === 0) {
    return;
  }

  const bootstrapNamespace = createUniqueNamespace(code);
  const replacementCallee = `${bootstrapNamespace}.platformBrowser`;
  for (const target of state.callTargets) {
    source.overwrite(target.start, target.end, replacementCallee);
  }

  if (!state.hasRemainingReference) {
    const bootstrapImport = findBootstrapImport(program.body);
    if (bootstrapImport) {
      removeImportSpecifier(code, source, bootstrapImport.declaration, bootstrapImport.specifier);
    }
  }

  prependStatement(
    code,
    source,
    `import * as ${bootstrapNamespace} from "@angular/platform-browser";\n`,
  );
}

/**
 * Finds the runtime import specifier that binds `platformBrowserDynamic`. A module can only
 * contain one binding with a given name, so at most one specifier can match.
 */
function findBootstrapImport(
  statements: readonly (Statement | Directive)[],
): { declaration: ImportDeclaration; specifier: ImportBindingSpecifier } | undefined {
  for (const statement of statements) {
    if (statement.type !== 'ImportDeclaration' || statement.importKind === 'type') {
      continue;
    }

    const specifier = statement.specifiers.find(
      (candidate) =>
        candidate.local.name === PLATFORM_BROWSER_DYNAMIC_NAME &&
        (candidate.type !== 'ImportSpecifier' || candidate.importKind !== 'type'),
    );
    if (specifier) {
      return { declaration: statement, specifier };
    }
  }

  return undefined;
}

function visitStatements(
  state: ReferenceSearchState,
  statements: readonly (Statement | Directive)[],
): void {
  for (const statement of statements) {
    visitNode(state, statement);
  }
}

function visitScopedBlock(
  state: ReferenceSearchState,
  statements: readonly (Statement | Directive)[],
  checkVar: boolean,
): void {
  if (
    hasLexicalBindingInStatements(statements, PLATFORM_BROWSER_DYNAMIC_NAME) ||
    (checkVar && hasVarBindingInStatements(statements, PLATFORM_BROWSER_DYNAMIC_NAME))
  ) {
    return;
  }

  visitStatements(state, statements);
}

function visitNode(state: ReferenceSearchState, node: Node | null | undefined): void {
  if (!node || ('declare' in node && node.declare)) {
    return;
  }

  switch (node.type) {
    case 'ImportDeclaration':
    case 'ExportAllDeclaration':
    case 'BreakStatement':
    case 'ContinueStatement':
    case 'Literal':
    case 'PrivateIdentifier':
    case 'ThisExpression':
    case 'Super':
    case 'DebuggerStatement':
    case 'EmptyStatement':
      break;

    case 'Identifier':
      if (node.name === PLATFORM_BROWSER_DYNAMIC_NAME) {
        state.hasRemainingReference = true;
      }
      break;

    case 'CallExpression':
      if (node.callee.type === 'Identifier' && node.callee.name === PLATFORM_BROWSER_DYNAMIC_NAME) {
        state.callTargets.push(node.callee);
      } else {
        visitNode(state, node.callee);
      }
      for (const arg of node.arguments) {
        visitNode(state, arg);
      }
      break;

    case 'MemberExpression':
      visitNode(state, node.object);
      if (node.computed) {
        visitNode(state, node.property);
      }
      break;

    case 'Property':
      if (node.computed) {
        visitNode(state, node.key);
      }
      visitNode(state, node.value);
      break;

    case 'MethodDefinition':
    case 'PropertyDefinition':
    case 'AccessorProperty':
      for (const decorator of node.decorators) {
        visitNode(state, decorator);
      }
      if (node.computed) {
        visitNode(state, node.key);
      }
      visitNode(state, node.value);
      break;

    case 'ClassDeclaration':
    case 'ClassExpression':
      for (const decorator of node.decorators) {
        visitNode(state, decorator);
      }
      visitNode(state, node.superClass);
      if (node.type !== 'ClassExpression' || node.id?.name !== PLATFORM_BROWSER_DYNAMIC_NAME) {
        visitNode(state, node.body);
      }
      break;

    case 'StaticBlock':
      visitScopedBlock(state, node.body, true);
      break;

    case 'BlockStatement':
      visitScopedBlock(state, node.body, false);
      break;

    case 'SwitchStatement':
      visitNode(state, node.discriminant);
      if (
        !node.cases.some((switchCase) =>
          hasLexicalBindingInStatements(switchCase.consequent, PLATFORM_BROWSER_DYNAMIC_NAME),
        )
      ) {
        for (const switchCase of node.cases) {
          visitNode(state, switchCase.test);
          visitStatements(state, switchCase.consequent);
        }
      }
      break;

    case 'ForStatement':
      if (
        node.init?.type !== 'VariableDeclaration' ||
        !hasLexicalVariableDeclarationBinding(node.init, PLATFORM_BROWSER_DYNAMIC_NAME)
      ) {
        visitNode(state, node.init);
        visitNode(state, node.test);
        visitNode(state, node.update);
        visitNode(state, node.body);
      }
      break;

    case 'ForInStatement':
    case 'ForOfStatement':
      if (
        node.left.type !== 'VariableDeclaration' ||
        !hasLexicalVariableDeclarationBinding(node.left, PLATFORM_BROWSER_DYNAMIC_NAME)
      ) {
        visitNode(state, node.left);
        visitNode(state, node.right);
        visitNode(state, node.body);
      }
      break;

    case 'CatchClause':
      // The entire pattern is in scope for its own default initializers, so a binding in any
      // position shadows `platformBrowserDynamic` for all of them and for the body.
      if (!patternBindsName(node.param, PLATFORM_BROWSER_DYNAMIC_NAME)) {
        visitBindingPattern(state, node.param);
        visitNode(state, node.body);
      }
      break;

    case 'FunctionDeclaration':
    case 'FunctionExpression':
    case 'ArrowFunctionExpression':
      visitFunction(state, node);
      break;

    case 'VariableDeclaration':
      for (const declarator of node.declarations) {
        visitBindingPattern(state, declarator.id);
        visitNode(state, declarator.init);
      }
      break;

    case 'LabeledStatement':
      visitNode(state, node.body);
      break;

    case 'ExportNamedDeclaration':
      visitExportNamedDeclaration(state, node);
      break;

    case 'TSAsExpression':
    case 'TSTypeAssertion':
    case 'TSNonNullExpression':
    case 'TSSatisfiesExpression':
    case 'TSInstantiationExpression':
    case 'TSExportAssignment':
      visitNode(state, node.expression);
      break;

    case 'TSEnumDeclaration':
      for (const member of node.body.members) {
        visitNode(state, member.initializer);
      }
      break;

    case 'TSModuleDeclaration':
      if (node.body?.type === 'TSModuleBlock') {
        visitScopedBlock(state, node.body.body, true);
      }
      break;

    case 'TSImportEqualsDeclaration':
      if (node.importKind !== 'type' && node.moduleReference.type !== 'TSExternalModuleReference') {
        visitNode(state, node.moduleReference);
      }
      break;

    case 'TSQualifiedName':
      visitNode(state, node.left);
      break;

    default:
      visitChildren(state, node);
      break;
  }
}

function visitExportNamedDeclaration(
  state: ReferenceSearchState,
  node: Extract<Node, { type: 'ExportNamedDeclaration' }>,
): void {
  if (node.exportKind === 'type' || node.source !== null) {
    return;
  }
  if (node.declaration) {
    visitNode(state, node.declaration);
  }
  for (const specifier of node.specifiers) {
    if (
      specifier.exportKind !== 'type' &&
      specifier.local.type === 'Identifier' &&
      specifier.local.name === PLATFORM_BROWSER_DYNAMIC_NAME
    ) {
      state.hasRemainingReference = true;
    }
  }
}

function visitChildren(state: ReferenceSearchState, node: Node): void {
  if (node.type.startsWith('TS')) {
    return;
  }

  const keys = state.visitorKeys[node.type];
  if (!keys) {
    return;
  }

  const record = node as unknown as Record<string, Node | (Node | null)[] | null | undefined>;
  for (const key of keys) {
    const child = record[key];
    if (!child) {
      continue;
    }
    if (Array.isArray(child)) {
      for (const item of child) {
        visitNode(state, item);
      }
    } else {
      visitNode(state, child);
    }
  }
}

/**
 * Visits the computed property keys and default value initializers of a binding pattern (e.g.,
 * variable declarator, parameter, or catch binding). The bound names are not references; use
 * `patternBindsName` to determine whether the pattern binds `PLATFORM_BROWSER_DYNAMIC_NAME`.
 */
function visitBindingPattern(state: ReferenceSearchState, pattern: Node | null | undefined): void {
  if (!pattern) {
    return;
  }

  switch (pattern.type) {
    case 'AssignmentPattern':
      if (!patternBindsName(pattern.left, PLATFORM_BROWSER_DYNAMIC_NAME)) {
        visitNode(state, pattern.right);
        visitBindingPattern(state, pattern.left);
      }
      break;

    case 'RestElement':
      visitBindingPattern(state, pattern.argument);
      break;

    case 'TSParameterProperty':
      visitBindingPattern(state, pattern.parameter);
      break;

    case 'ArrayPattern':
      for (const element of pattern.elements) {
        visitBindingPattern(state, element);
      }
      break;

    case 'ObjectPattern':
      for (const prop of pattern.properties) {
        if (prop.type === 'RestElement') {
          visitBindingPattern(state, prop.argument);
        } else {
          if (prop.computed) {
            visitNode(state, prop.key);
          }
          visitBindingPattern(state, prop.value);
        }
      }
      break;
  }
}

function visitFunction(
  state: ReferenceSearchState,
  node: FunctionNode | ArrowFunctionExpression,
): void {
  if (node.type === 'FunctionExpression' && node.id?.name === PLATFORM_BROWSER_DYNAMIC_NAME) {
    return;
  }

  const params: readonly ParamPattern[] = node.params;

  // Parameter decorators are evaluated in the scope enclosing the function, so they are visited
  // even when a parameter shadows `platformBrowserDynamic`.
  for (const param of params) {
    for (const decorator of param.decorators ?? []) {
      visitNode(state, decorator);
    }
  }

  // All parameters share one scope, which allows a default initializer to reference a parameter
  // declared after it. Check every parameter before visiting any of the default initializers.
  if (params.some((param) => patternBindsName(param, PLATFORM_BROWSER_DYNAMIC_NAME))) {
    return;
  }

  for (const param of params) {
    visitBindingPattern(state, param);
  }

  if (!node.body) {
    return;
  }

  if (node.body.type === 'BlockStatement') {
    visitScopedBlock(state, node.body.body, true);
  } else {
    visitNode(state, node.body);
  }
}

function createUniqueNamespace(code: string): string {
  let index = 1;
  while (code.includes(`${BOOTSTRAP_NAMESPACE_PREFIX}${index}`)) {
    index++;
  }

  return `${BOOTSTRAP_NAMESPACE_PREFIX}${index}`;
}

function patternBindsName(pattern: Node | null | undefined, name: string): boolean {
  if (!pattern) {
    return false;
  }

  switch (pattern.type) {
    case 'Identifier':
      return pattern.name === name;
    case 'AssignmentPattern':
      return patternBindsName(pattern.left, name);
    case 'RestElement':
      return patternBindsName(pattern.argument, name);
    case 'TSParameterProperty':
      return patternBindsName(pattern.parameter, name);
    case 'ArrayPattern':
      return pattern.elements.some((element) => patternBindsName(element, name));
    case 'ObjectPattern':
      return pattern.properties.some((prop) =>
        prop.type === 'RestElement'
          ? patternBindsName(prop.argument, name)
          : patternBindsName(prop.value, name),
      );
    default:
      return false;
  }
}

function hasLexicalVariableDeclarationBinding(
  declaration: Extract<Node, { type: 'VariableDeclaration' }>,
  name: string,
): boolean {
  return (
    !declaration.declare &&
    declaration.kind !== 'var' &&
    declaration.declarations.some((declarator) => patternBindsName(declarator.id, name))
  );
}

function hasLexicalBindingInStatement(statement: Statement | Directive, name: string): boolean {
  if (statement.type === 'ExportNamedDeclaration') {
    return statement.exportKind !== 'type' && statement.declaration
      ? hasLexicalBindingInStatement(statement.declaration, name)
      : false;
  }
  if (statement.type === 'ExportDefaultDeclaration') {
    const decl = statement.declaration;

    return (
      (decl.type === 'FunctionDeclaration' || decl.type === 'ClassDeclaration') &&
      !decl.declare &&
      decl.id?.name === name
    );
  }
  if ('declare' in statement && statement.declare) {
    return false;
  }

  switch (statement.type) {
    case 'VariableDeclaration':
      return hasLexicalVariableDeclarationBinding(statement, name);
    case 'FunctionDeclaration':
    case 'ClassDeclaration':
    case 'TSEnumDeclaration':
      return statement.id?.name === name;
    case 'TSImportEqualsDeclaration':
      return statement.importKind !== 'type' && statement.id.name === name;
    case 'TSModuleDeclaration':
      return statement.id.type === 'Identifier' && statement.id.name === name;
    default:
      return false;
  }
}

function hasLexicalBindingInStatements(
  statements: readonly (Statement | Directive)[],
  name: string,
): boolean {
  return statements.some((statement) => hasLexicalBindingInStatement(statement, name));
}

function hasVarBindingInStatements(
  statements: readonly (Statement | Directive | null | undefined)[],
  name: string,
): boolean {
  for (const statement of statements) {
    if (statement && hasVarBindingInNode(statement, name)) {
      return true;
    }
  }

  return false;
}

function hasVarBindingInNode(node: Statement | Directive, name: string): boolean {
  if ('declare' in node && node.declare) {
    return false;
  }

  switch (node.type) {
    case 'VariableDeclaration':
      return (
        node.kind === 'var' &&
        node.declarations.some((declarator) => patternBindsName(declarator.id, name))
      );
    case 'ExportNamedDeclaration':
      return node.declaration ? hasVarBindingInNode(node.declaration, name) : false;
    case 'BlockStatement':
      return hasVarBindingInStatements(node.body, name);
    case 'IfStatement':
      return (
        hasVarBindingInNode(node.consequent, name) ||
        (node.alternate ? hasVarBindingInNode(node.alternate, name) : false)
      );
    case 'SwitchStatement':
      return node.cases.some((switchCase) =>
        hasVarBindingInStatements(switchCase.consequent, name),
      );
    case 'ForStatement':
      return (
        (node.init?.type === 'VariableDeclaration' && hasVarBindingInNode(node.init, name)) ||
        hasVarBindingInNode(node.body, name)
      );
    case 'ForInStatement':
    case 'ForOfStatement':
      return (
        (node.left.type === 'VariableDeclaration' && hasVarBindingInNode(node.left, name)) ||
        hasVarBindingInNode(node.body, name)
      );
    case 'WhileStatement':
    case 'DoWhileStatement':
    case 'WithStatement':
    case 'LabeledStatement':
      return hasVarBindingInNode(node.body, name);
    case 'TryStatement':
      return (
        hasVarBindingInNode(node.block, name) ||
        (node.handler ? hasVarBindingInNode(node.handler.body, name) : false) ||
        (node.finalizer ? hasVarBindingInNode(node.finalizer, name) : false)
      );
    default:
      // `var` does not hoist across function, class, or namespace boundaries.
      return false;
  }
}

/**
 * Removes `target` from `declaration`, or the entire declaration when it is the only specifier.
 *
 * The removed ranges are derived from the offsets of the neighboring specifier nodes instead of
 * scanning the text between them, so any whitespace or comments accepted by the parser are
 * handled. Comments adjacent to the removed specifier are removed along with it.
 */
function removeImportSpecifier(
  code: string,
  source: AngularTransformContext['source'],
  declaration: ImportDeclaration,
  target: ImportBindingSpecifier,
): void {
  const { specifiers } = declaration;
  if (specifiers.length === 1) {
    removeEntireImportDeclaration(code, source, declaration);

    return;
  }

  // Specifiers are ordered as written: an optional default import followed by either a namespace
  // import or the named imports.
  const index = specifiers.indexOf(target);
  const next = specifiers[index + 1];
  const previous = specifiers[index - 1];

  if (next) {
    if (target.type === 'ImportDefaultSpecifier' && next.type === 'ImportSpecifier') {
      // `import target, { A } from '...'` -> `import { A } from '...'`.
      source.overwrite(target.start, next.start, '{ ');
    } else {
      // `{ target, A }` -> `{ A }` or `import target, * as ns` -> `import * as ns`.
      source.remove(target.start, next.start);
    }
  } else if (previous.type === 'ImportSpecifier' || target.type === 'ImportNamespaceSpecifier') {
    // `{ A, target }` -> `{ A }` or `import Def, * as target` -> `import Def`.
    source.remove(previous.end, target.end);
  } else {
    // `import Def, { target } from '...'` -> `import Def from '...'`.
    source.overwrite(previous.end, declaration.source.start, ' from ');
  }
}

function removeEntireImportDeclaration(
  code: string,
  source: AngularTransformContext['source'],
  declaration: ImportDeclaration,
): void {
  let start = declaration.start;
  let end = declaration.end;

  // When the import occupies its own line(s), strip its leading indentation and trailing newline
  // so no stray blank line is left behind.
  let lineStart = start;
  while (lineStart > 0 && (code[lineStart - 1] === ' ' || code[lineStart - 1] === '\t')) {
    lineStart--;
  }
  if (lineStart === 0 || code[lineStart - 1] === '\n' || code[lineStart - 1] === '\r') {
    let lineEnd = end;
    while (lineEnd < code.length && (code[lineEnd] === ' ' || code[lineEnd] === '\t')) {
      lineEnd++;
    }
    if (lineEnd === code.length) {
      start = lineStart;
      end = lineEnd;
    } else if (code[lineEnd] === '\n') {
      start = lineStart;
      end = lineEnd + 1;
    } else if (code[lineEnd] === '\r') {
      start = lineStart;
      end = code[lineEnd + 1] === '\n' ? lineEnd + 2 : lineEnd + 1;
    }
  }

  source.remove(start, end);
}
