/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import path from 'node:path';
import type ts from 'typescript';
import { isSubDirectory, toPosixPath } from '../../../utils/path';

const NODE_MODULES_SEGMENT_REGEXP = /(?:^|\/)node_modules(?:\/|$)/;

/**
 * Configuration for validating library source files against non-relative internal imports
 * (such as TypeScript `paths` aliases, `baseUrl` imports, or `package.json` `#` subpath imports).
 */
export interface LibraryImportValidationOptions {
  /** Absolute POSIX path to the library project root directory. */
  projectRoot: string;

  /**
   * Exact non-relative specifiers permitted to resolve inside the library
   * (such as compiled entry point names and non-wildcard `package.json` `exports` subpaths).
   */
  allowedSpecifiers: ReadonlySet<string>;
}

/**
 * Returns the POSIX path of `filePath` relative to `projectRoot` if `filePath` lies inside
 * `projectRoot` and not under a `node_modules` directory; otherwise returns `undefined`.
 */
function getInternalRelativePath(projectRoot: string, filePath: string): string | undefined {
  if (!isSubDirectory(projectRoot, filePath)) {
    return undefined;
  }

  const relativePath = toPosixPath(path.relative(projectRoot, filePath));
  if (!relativePath || NODE_MODULES_SEGMENT_REGEXP.test(relativePath)) {
    return undefined;
  }

  return relativePath;
}

/**
 * Returns `true` when `specifier` is a non-relative, non-absolute module specifier that is not a
 * `node:` built-in or an explicitly allowed library export specifier.
 */
function isCandidateNonRelativeSpecifier(
  specifier: string,
  allowedSpecifiers: ReadonlySet<string>,
): boolean {
  return (
    specifier.length > 0 &&
    specifier[0] !== '.' &&
    !path.posix.isAbsolute(specifier) &&
    !path.win32.isAbsolute(specifier) &&
    !specifier.startsWith('node:') &&
    !allowedSpecifiers.has(specifier)
  );
}

/**
 * Collects AST string literal nodes representing module specifiers referenced by `sourceFile`.
 */
function collectModuleSpecifierLiterals(
  typeScript: typeof ts,
  sourceFile: ts.SourceFile,
): ts.StringLiteralLike[] {
  const literals: ts.StringLiteralLike[] = [];

  const visit = (node: ts.Node): void => {
    if (typeScript.isImportDeclaration(node)) {
      if (typeScript.isStringLiteralLike(node.moduleSpecifier)) {
        literals.push(node.moduleSpecifier);
      }

      return;
    }

    if (typeScript.isExportDeclaration(node)) {
      if (node.moduleSpecifier && typeScript.isStringLiteralLike(node.moduleSpecifier)) {
        literals.push(node.moduleSpecifier);
      }

      return;
    }

    if (typeScript.isImportEqualsDeclaration(node)) {
      if (
        typeScript.isExternalModuleReference(node.moduleReference) &&
        typeScript.isStringLiteralLike(node.moduleReference.expression)
      ) {
        literals.push(node.moduleReference.expression);
      }

      return;
    }

    if (
      typeScript.isCallExpression(node) &&
      node.expression.kind === typeScript.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0 &&
      typeScript.isStringLiteralLike(node.arguments[0])
    ) {
      literals.push(node.arguments[0]);
    } else if (
      typeScript.isImportTypeNode(node) &&
      typeScript.isLiteralTypeNode(node.argument) &&
      typeScript.isStringLiteralLike(node.argument.literal)
    ) {
      literals.push(node.argument.literal);
    } else if (typeScript.isModuleDeclaration(node) && typeScript.isStringLiteral(node.name)) {
      literals.push(node.name);
    }

    typeScript.forEachChild(node, visit);
  };

  typeScript.forEachChild(sourceFile, visit);

  return literals;
}

/**
 * Yields TypeScript error diagnostics for any non-relative import inside `sourceFile` that
 * resolves to an internal file under `validation.projectRoot` (excluding declared `exports` and
 * `node_modules`). Reuses `compilerHost`'s existing module resolution cache.
 */
export function* collectNonRelativeInternalImportDiagnostics(
  typeScript: typeof ts,
  sourceFile: ts.SourceFile,
  compilerOptions: ts.CompilerOptions,
  compilerHost: ts.CompilerHost,
  validation: LibraryImportValidationOptions,
): Iterable<ts.Diagnostic> {
  if (!getInternalRelativePath(validation.projectRoot, sourceFile.fileName)) {
    return;
  }

  const moduleResolutionCache = compilerHost.getModuleResolutionCache?.();

  for (const literal of collectModuleSpecifierLiterals(typeScript, sourceFile)) {
    const specifier = literal.text;
    if (!isCandidateNonRelativeSpecifier(specifier, validation.allowedSpecifiers)) {
      continue;
    }

    const mode = typeScript.getModeForUsageLocation(sourceFile, literal, compilerOptions);
    const { resolvedModule } = typeScript.resolveModuleName(
      specifier,
      sourceFile.fileName,
      compilerOptions,
      compilerHost,
      moduleResolutionCache,
      undefined,
      mode,
    );

    if (!resolvedModule || resolvedModule.isExternalLibraryImport) {
      continue;
    }

    const relativeTarget = getInternalRelativePath(
      validation.projectRoot,
      resolvedModule.resolvedFileName,
    );
    if (!relativeTarget) {
      continue;
    }

    yield {
      category: typeScript.DiagnosticCategory.Error,
      code: 0,
      source: 'angular-cli',
      file: sourceFile,
      start: literal.getStart(sourceFile),
      length: literal.getWidth(sourceFile),
      messageText: `Non-relative import '${specifier}' resolves to internal library file '${relativeTarget}'.`,
      relatedInformation: [
        {
          category: typeScript.DiagnosticCategory.Message,
          code: 0,
          file: undefined,
          start: undefined,
          length: undefined,
          messageText:
            'The library builder treats non-relative imports as external. ' +
            "Use a relative import path instead, or expose the module as an entry point in 'package.json' exports.",
        },
      ],
    };
  }
}
