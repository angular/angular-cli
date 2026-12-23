/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type * as ng from '@angular/compiler-cli';
import type { PartialMessage } from 'esbuild';
import * as path from 'node:path';
import type ts from 'typescript';
import { toPosixPath } from '../../../utils/path';

export interface CompilerOptionOverrides {
  sourcemap?: boolean;
  preserveSymlinks?: boolean;
  cachePath?: string;
  externalRuntimeStyles?: boolean;
  enableHmr?: boolean;
  instrumentForCoverage?: boolean;
  includeTestMetadata?: boolean;
  customConditions?: string[];
  rootFiles?: string[];
  declarationMap?: boolean;
  compilationMode?: 'full' | 'partial';
  paths?: Record<string, string[]>;
  basePath?: string;
}

export function transformCompilerOptions(
  typeScript: typeof ts,
  baseCompilerOptions: ng.CompilerOptions,
  overrides?: CompilerOptionOverrides,
  tsconfig?: string,
  buildType: 'application' | 'library' = 'application',
): { compilerOptions: ng.CompilerOptions; warnings: PartialMessage[] } {
  const compilerOptions = { ...baseCompilerOptions };
  const warnings: PartialMessage[] = [];
  const isLibrary = buildType === 'library';

  if (isLibrary) {
    compilerOptions.target = typeScript.ScriptTarget.ES2022;
    compilerOptions.module = typeScript.ModuleKind.Preserve;
    compilerOptions.importHelpers = true;
    compilerOptions.declaration = true;
    compilerOptions.declarationMap = !!(
      overrides?.declarationMap ?? compilerOptions.declarationMap
    );
    compilerOptions.declarationDir = undefined;
  }

  if (
    compilerOptions.target === undefined ||
    compilerOptions.target < typeScript.ScriptTarget.ES2022
  ) {
    // If 'useDefineForClassFields' is already defined in the users project leave the value as is.
    // Otherwise fallback to false due to https://github.com/microsoft/TypeScript/issues/45995
    // which breaks the deprecated `@Effects` NGRX decorator and potentially other existing code as well.
    compilerOptions.target = typeScript.ScriptTarget.ES2022;
    compilerOptions.useDefineForClassFields ??= false;

    warnings.push({
      text:
        `TypeScript compiler options 'target' and 'useDefineForClassFields' are set to 'ES2022' and ` +
        `'false' respectively by the Angular CLI.`,
      location: tsconfig ? { file: tsconfig } : null,
      notes: [
        {
          text:
            'To control ECMA version and features use the Browserslist configuration. ' +
            'For more information, see https://angular.dev/tools/cli/build#configuring-browser-compatibility',
        },
      ],
    });
  }

  if (!isLibrary && compilerOptions.compilationMode === 'partial') {
    warnings.push({
      text: 'Angular partial compilation mode is not supported when building applications.',
      location: null,
      notes: [{ text: 'Full compilation mode will be used instead.' }],
    });
    compilerOptions.compilationMode = 'full';
  } else if (overrides?.compilationMode) {
    compilerOptions.compilationMode = overrides.compilationMode;
  } else if (isLibrary) {
    compilerOptions.compilationMode ??= 'partial';
  }

  // Enable incremental compilation by default if caching is enabled and incremental is not explicitly disabled
  if (compilerOptions.incremental !== false && overrides?.cachePath) {
    compilerOptions.incremental = true;
    // Set the build info file location to the configured cache directory
    compilerOptions.tsBuildInfoFile = path.join(overrides.cachePath, '.tsbuildinfo');
  } else {
    compilerOptions.incremental = false;
  }

  if (
    compilerOptions.module === undefined ||
    compilerOptions.module < typeScript.ModuleKind.ES2015
  ) {
    compilerOptions.module = typeScript.ModuleKind.ES2022;
    warnings.push({
      text: `TypeScript compiler options 'module' values 'CommonJS', 'UMD', 'System' and 'AMD' are not supported.`,
      location: null,
      notes: [{ text: `The 'module' option will be set to 'ES2022' instead.` }],
    });
  }

  if (compilerOptions.isolatedModules && compilerOptions.emitDecoratorMetadata) {
    warnings.push({
      text: `TypeScript compiler option 'isolatedModules' may prevent the 'emitDecoratorMetadata' option from emitting all metadata.`,
      location: null,
      notes: [
        {
          text:
            `The 'emitDecoratorMetadata' option is not required by Angular ` +
            'and can be removed if not explicitly required by the project.',
        },
      ],
    });
  }

  // Synchronize custom resolve conditions.
  // Set if using the supported bundler resolution mode (bundler is the default in new projects)
  if (
    compilerOptions.moduleResolution === typeScript.ModuleResolutionKind.Bundler ||
    compilerOptions.module === typeScript.ModuleKind.Preserve
  ) {
    compilerOptions.customConditions = overrides?.customConditions;
  }

  return {
    compilerOptions: {
      ...compilerOptions,
      basePath: overrides?.basePath ? toPosixPath(overrides.basePath) : compilerOptions.basePath,
      noEmit: false,
      noEmitOnError: false,
      emitDeclarationOnly: false,
      composite: false,
      inlineSources: !!overrides?.sourcemap,
      inlineSourceMap: !isLibrary && !!overrides?.sourcemap,
      sourceMap: isLibrary ? !!overrides?.sourcemap : undefined,
      mapRoot: undefined,
      sourceRoot: undefined,
      preserveSymlinks: overrides?.preserveSymlinks,
      externalRuntimeStyles: overrides?.externalRuntimeStyles,
      _enableHmr: !!overrides?.enableHmr,
      // TypeScript transpilation is forced if:
      // - Building a library (TypeScript emits both .js and .d.ts in a single pass).
      // - isolatedModules is disabled (TS needs full module types to emit JS).
      // - Karma code coverage is active (the coverage instrumentation transformer is Babel-based
      //   and cannot parse raw TypeScript code; Vitest handles coverage instrumentation downstream).
      _useTypeScriptTranspilation:
        isLibrary || !compilerOptions.isolatedModules || !!overrides?.instrumentForCoverage,
      supportTestBed: isLibrary ? undefined : !!overrides?.includeTestMetadata,
      supportJitMode: isLibrary ? undefined : !!overrides?.includeTestMetadata,
      paths: overrides?.paths
        ? { ...baseCompilerOptions.paths, ...overrides.paths }
        : baseCompilerOptions.paths,
    },
    warnings,
  };
}

/**
 * Validates that the compiler options and build configuration are supported by transform
 * compilation mode. Throws an error describing every unsupported setting and how to resolve it.
 */
export function assertTransformCompilationSupported(
  compilerOptions: {
    isolatedModules?: boolean;
    emitDecoratorMetadata?: boolean;
    externalRuntimeStyles?: boolean;
  },
  overrides?: Pick<CompilerOptionOverrides, 'instrumentForCoverage' | 'externalRuntimeStyles'>,
  buildType: 'application' | 'library' = 'application',
): void {
  const issues: string[] = [];

  if (buildType === 'library') {
    issues.push(
      'Library builds are not supported because transform compilation mode does not emit ' +
        'TypeScript declaration files. Use AOT compilation mode instead.',
    );
  }

  if (!compilerOptions.isolatedModules) {
    issues.push(
      `The TypeScript 'isolatedModules' compiler option must be enabled. ` +
        `Set "isolatedModules": true in the project's tsconfig.`,
    );
  }

  if (compilerOptions.emitDecoratorMetadata) {
    issues.push(
      `The TypeScript 'emitDecoratorMetadata' compiler option is not supported. ` +
        `Remove 'emitDecoratorMetadata' or set it to false in the project's tsconfig.`,
    );
  }

  if (overrides?.instrumentForCoverage) {
    issues.push(
      'Code coverage instrumentation is not supported because transform compilation mode emits ' +
        'TypeScript rather than JavaScript. Disable code coverage or use AOT compilation mode.',
    );
  }

  if (overrides?.externalRuntimeStyles ?? compilerOptions.externalRuntimeStyles) {
    issues.push(
      'External runtime component stylesheets are not supported. ' +
        `Unset 'NG_HMR_CSTYLES' or use AOT compilation mode.`,
    );
  }

  if (issues.length === 1) {
    throw new Error(`Transform compilation mode is not supported: ${issues[0]}`);
  }

  if (issues.length > 1) {
    throw new Error(
      `Transform compilation mode is not supported with the current configuration:\n` +
        issues.map((issue) => `- ${issue}`).join('\n'),
    );
  }
}
