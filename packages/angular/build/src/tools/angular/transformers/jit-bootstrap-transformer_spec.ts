/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { parseSync } from 'oxc-parser';
import ts from 'typescript';
import { type AngularTransformOptions, transformAngularCode } from './transform';

describe('jitBootstrapTransformer', () => {
  const defaultFilename = '/project/src/main.ts';

  const transformSource = (
    sourceCode: string,
    options?: Partial<AngularTransformOptions> & { filename?: string },
  ): Promise<string> => {
    const { filename = defaultFilename, ...transformOptions } = options ?? {};

    return transformAngularCode(filename, sourceCode, {
      replaceBootstrap: true,
      ...transformOptions,
    });
  };

  async function emitAndTransform(
    files: Record<string, string>,
    entryFile = defaultFilename,
  ): Promise<string> {
    const compilerOptions: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ES2022,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      noLib: true,
    };

    const host: ts.CompilerHost = {
      getSourceFile: (fileName, languageVersion) =>
        files[fileName] !== undefined
          ? ts.createSourceFile(fileName, files[fileName], languageVersion, true)
          : undefined,
      getDefaultLibFileName: () => '/lib.d.ts',
      writeFile: () => undefined,
      getCurrentDirectory: () => '/project',
      getCanonicalFileName: (fileName) => fileName,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => '\n',
      fileExists: (fileName) => files[fileName] !== undefined,
      readFile: (fileName) => files[fileName],
    };

    const program = ts.createProgram([entryFile], compilerOptions, host);
    let output = '';
    const sourceFile = program.getSourceFile(entryFile);
    expect(sourceFile).toBeDefined();

    program.emit(sourceFile, (_fileName, text) => {
      output = text;
    });

    return transformAngularCode(entryFile, output, {
      isJavaScript: true,
      replaceBootstrap: true,
    });
  }

  const extractInlineSourceMap = (
    code: string,
  ): { version: number; sources: string[]; sourcesContent?: string[]; mappings: string } => {
    const matches = [
      ...code.matchAll(/\/\/# sourceMappingURL=data:application\/json;charset=utf-8;base64,(\S+)/g),
    ];
    expect(matches.length).toBe(1);

    return JSON.parse(Buffer.from(matches[0][1], 'base64').toString('utf-8')) as {
      version: number;
      sources: string[];
      sourcesContent?: string[];
      mappings: string;
    };
  };

  const platformBrowserDynamicStub = `
    export declare function platformBrowserDynamic(extraProviders?: unknown[]): {
      bootstrapModule(moduleType: unknown): Promise<unknown>;
    };
    export const VERSION = '0.0.0';
    export interface PlatformHelper {}
  `;

  it('replaces platformBrowserDynamic and removes its import when no other specifiers remain', async () => {
    const output = await emitAndTransform({
      '/project/node_modules/@angular/platform-browser-dynamic/index.d.ts':
        platformBrowserDynamicStub,
      '/project/src/app.module.ts': 'export class AppModule {}',
      '/project/src/main.ts': `
        import { platformBrowserDynamic, PlatformHelper } from '@angular/platform-browser-dynamic';
        import { AppModule } from './app.module';

        export { PlatformHelper };
        platformBrowserDynamic().bootstrapModule(AppModule);
      `,
    });

    expect(output).toContain(`import * as __NgCli_bootstrap_1 from "@angular/platform-browser";`);
    expect(output).toContain(`__NgCli_bootstrap_1.platformBrowser().bootstrapModule(AppModule);`);
    expect(output).not.toContain('@angular/platform-browser-dynamic');
    expect(parseSync(defaultFilename, output, { lang: 'js' }).errors).toEqual([]);
  });

  it('removes only platformBrowserDynamic specifier when another runtime export from the same module is used', async () => {
    const output = await emitAndTransform({
      '/project/node_modules/@angular/platform-browser-dynamic/index.d.ts':
        platformBrowserDynamicStub,
      '/project/src/app.module.ts': 'export class AppModule {}',
      '/project/src/main.ts': `
        import { platformBrowserDynamic, VERSION, PlatformHelper } from '@angular/platform-browser-dynamic';
        import { AppModule } from './app.module';

        export type { PlatformHelper };
        export const version = VERSION;
        platformBrowserDynamic().bootstrapModule(AppModule);
      `,
    });

    expect(output).toContain(`import { VERSION } from '@angular/platform-browser-dynamic';`);
    expect(output).not.toContain('PlatformHelper');
    expect(output).toContain(`__NgCli_bootstrap_1.platformBrowser().bootstrapModule(AppModule);`);
    expect(parseSync(defaultFilename, output, { lang: 'js' }).errors).toEqual([]);
  });

  it('preserves other specifiers in raw isolatedModules TypeScript for downstream esbuild elision', async () => {
    const source = [
      `import { platformBrowserDynamic, type PlatformHelper, VERSION } from '@angular/platform-browser-dynamic';`,
      `import { AppModule } from './app.module';`,
      `export type { PlatformHelper };`,
      `export const version = VERSION;`,
      `platformBrowserDynamic().bootstrapModule(AppModule);`,
      '',
    ].join('\n');

    const output = await transformSource(source);
    expect(output).toContain(
      `import { type PlatformHelper, VERSION } from '@angular/platform-browser-dynamic';`,
    );
    expect(output).toContain(`import * as __NgCli_bootstrap_1 from "@angular/platform-browser";`);
    expect(output).toContain(`__NgCli_bootstrap_1.platformBrowser().bootstrapModule(AppModule);`);
    expect(parseSync(defaultFilename, output).errors).toEqual([]);
  });

  it('replaces platformBrowserDynamic imported from a local barrel re-export', async () => {
    const source = [
      `import { platformBrowserDynamic } from './platform-reexport';`,
      `platformBrowserDynamic().bootstrapModule(AppModule);`,
    ].join('\n');

    const output = await transformSource(source);
    expect(output).not.toContain('./platform-reexport');
    expect(output).toContain(`__NgCli_bootstrap_1.platformBrowser().bootstrapModule(AppModule);`);
  });

  it('handles first, middle, last, trailing-comma, and commented named specifier removals', async () => {
    const first = await transformSource(
      `import { platformBrowserDynamic, A } from 'm';\nplatformBrowserDynamic();\n`,
    );
    expect(first).toContain(`import { A } from 'm';`);
    expect(parseSync(defaultFilename, first).errors).toEqual([]);

    const middle = await transformSource(
      `import { A, platformBrowserDynamic, B } from 'm';\nplatformBrowserDynamic();\n`,
    );
    expect(middle).toContain(`import { A, B } from 'm';`);
    expect(parseSync(defaultFilename, middle).errors).toEqual([]);

    const last = await transformSource(
      `import { A, platformBrowserDynamic } from 'm';\nplatformBrowserDynamic();\n`,
    );
    expect(last).toContain(`import { A } from 'm';`);
    expect(parseSync(defaultFilename, last).errors).toEqual([]);

    const lastTrailingComma = await transformSource(
      `import { A, platformBrowserDynamic, } from 'm';\nplatformBrowserDynamic();\n`,
    );
    expect(lastTrailingComma).toContain(`import { A, } from 'm';`);
    expect(parseSync(defaultFilename, lastTrailingComma).errors).toEqual([]);

    const lastWithComment = await transformSource(
      [
        `import {`,
        `  A, // keep comment`,
        `  platformBrowserDynamic`,
        `} from 'm';`,
        `platformBrowserDynamic();`,
      ].join('\n'),
    );
    // The comment adjacent to the removed specifier is removed along with it.
    expect(lastWithComment).toContain(`import {\n  A\n} from 'm';`);
    expect(lastWithComment).not.toContain('platformBrowserDynamic');
    expect(parseSync(defaultFilename, lastWithComment).errors).toEqual([]);
  });

  it('removes specifiers separated by whitespace other than spaces and line breaks', async () => {
    // No-break space, form feed, vertical tab, and line separator.
    for (const ws of ['\u00A0', '\f', '\v', '\u2028']) {
      const cases: [importText: string, expected: string][] = [
        [`import { platformBrowserDynamic${ws}, A } from 'm';`, `import { A } from 'm';`],
        [
          `import { A${ws}, platformBrowserDynamic${ws}, B } from 'm';`,
          `import { A${ws}, B } from 'm';`,
        ],
        [`import { A${ws}, platformBrowserDynamic${ws}} from 'm';`, `import { A${ws}} from 'm';`],
        [`import platformBrowserDynamic${ws}, { A } from 'm';`, `import { A } from 'm';`],
        [`import Def, { platformBrowserDynamic${ws}} from 'm';`, `import Def from 'm';`],
      ];

      for (const [importText, expected] of cases) {
        const context = JSON.stringify(importText);
        const output = await transformSource(`${importText}\nplatformBrowserDynamic();\n`);
        expect(output).withContext(context).toContain(expected);
        expect(output).withContext(context).not.toContain('platformBrowserDynamic');
        expect(parseSync(defaultFilename, output).errors).withContext(context).toEqual([]);
      }
    }
  });

  it('handles default + named and default + namespace import combinations', async () => {
    const defaultPlusSoleNamed = await transformSource(
      `import Def, { platformBrowserDynamic } from 'm';\nexport { Def };\nplatformBrowserDynamic();\n`,
    );
    expect(defaultPlusSoleNamed).toContain(`import Def from 'm';`);
    expect(defaultPlusSoleNamed).not.toContain('{}');
    expect(parseSync(defaultFilename, defaultPlusSoleNamed).errors).toEqual([]);

    const defaultPlusTrailingCommaNamed = await transformSource(
      `import Def, { platformBrowserDynamic, } from 'm';\nexport { Def };\nplatformBrowserDynamic();\n`,
    );
    expect(defaultPlusTrailingCommaNamed).toContain(`import Def from 'm';`);
    expect(parseSync(defaultFilename, defaultPlusTrailingCommaNamed).errors).toEqual([]);

    const defaultRemovedPlusNamed = await transformSource(
      `import platformBrowserDynamic, { A } from 'm';\nexport { A };\nplatformBrowserDynamic();\n`,
    );
    expect(defaultRemovedPlusNamed).toContain(`import { A } from 'm';`);
    expect(parseSync(defaultFilename, defaultRemovedPlusNamed).errors).toEqual([]);

    const defaultPlusNamespace = await transformSource(
      `import Def, * as platformBrowserDynamic from 'm';\nexport { Def };\nplatformBrowserDynamic();\n`,
    );
    expect(defaultPlusNamespace).toContain(`import Def from 'm';`);
    expect(parseSync(defaultFilename, defaultPlusNamespace).errors).toEqual([]);
  });

  it('never leaves an empty import when removing the sole specifier', async () => {
    const source = `import { platformBrowserDynamic } from '@angular/platform-browser-dynamic';\nplatformBrowserDynamic();\n`;
    const output = await transformSource(source);

    expect(output).not.toContain('@angular/platform-browser-dynamic');
    expect(output).not.toContain('import {}');
    expect(parseSync(defaultFilename, output).errors).toEqual([]);
  });

  it('keeps the import when a remaining runtime reference exists', async () => {
    const cases = [
      `import { platformBrowserDynamic } from 'm';\nexport const fn = platformBrowserDynamic;\nplatformBrowserDynamic();\n`,
      `import { platformBrowserDynamic } from 'm';\nexport { platformBrowserDynamic };\nplatformBrowserDynamic();\n`,
      `import { platformBrowserDynamic } from 'm';\nexport const obj = { platformBrowserDynamic };\nplatformBrowserDynamic();\n`,
      `import { platformBrowserDynamic } from 'm';\nexport const x = platformBrowserDynamic.name;\nplatformBrowserDynamic();\n`,
    ];

    for (const source of cases) {
      const output = await transformSource(source);
      expect(output).withContext(source).toContain(`import { platformBrowserDynamic } from 'm';`);
      expect(output).withContext(source).toContain(`__NgCli_bootstrap_1.platformBrowser()`);
    }
  });

  it('ignores non-reference positions and type-only references when checking import usage', async () => {
    const source = [
      `import { platformBrowserDynamic } from 'm';`,
      `export type P = ReturnType<typeof platformBrowserDynamic>;`,
      `export type { platformBrowserDynamic };`,
      `export { other as platformBrowserDynamic };`,
      `export { platformBrowserDynamic } from 'other';`,
      `declare const x: typeof platformBrowserDynamic;`,
      `const a = obj.platformBrowserDynamic;`,
      `const b = { platformBrowserDynamic: 1 };`,
      `const { platformBrowserDynamic: renamed } = b;`,
      `class C { platformBrowserDynamic() {} }`,
      `platformBrowserDynamic: { break platformBrowserDynamic; }`,
      `platformBrowserDynamic().bootstrapModule(AppModule);`,
      '',
    ].join('\n');

    const output = await transformSource(source);
    expect(output).not.toContain(`from 'm'`);
    expect(output).toContain(`__NgCli_bootstrap_1.platformBrowser().bootstrapModule(AppModule);`);
    expect(parseSync(defaultFilename, output).errors).toEqual([]);
  });

  it('does not replace shadowed bindings and does not count them as references to the import', async () => {
    const source = [
      `import { platformBrowserDynamic } from 'm';`,
      `function withParam(platformBrowserDynamic: () => void) { return platformBrowserDynamic(); }`,
      `function withBlock() { const platformBrowserDynamic = () => 1; return platformBrowserDynamic; }`,
      `function withHoistedVar() { platformBrowserDynamic(); if (cond) { var platformBrowserDynamic = () => {}; } }`,
      `function withHoistedFn() { platformBrowserDynamic(); function platformBrowserDynamic() {} }`,
      `const withNamedFn = function platformBrowserDynamic() { return platformBrowserDynamic(); };`,
      `const withCatch = () => { try {} catch (platformBrowserDynamic) { return platformBrowserDynamic; } };`,
      `for (let platformBrowserDynamic = () => {}; false;) { platformBrowserDynamic(); }`,
      `platformBrowserDynamic().bootstrapModule(AppModule);`,
      '',
    ].join('\n');

    const output = await transformSource(source);
    expect(output).not.toContain(`from 'm'`);
    expect(output).toContain(`return platformBrowserDynamic();`);
    expect(output).toContain(`return platformBrowserDynamic;`);
    expect(output).toContain(`__NgCli_bootstrap_1.platformBrowser().bootstrapModule(AppModule);`);
    expect(parseSync(defaultFilename, output).errors).toEqual([]);
  });

  it('treats a parameter list or catch binding as shadowing its own default initializers', async () => {
    const source = [
      `import { platformBrowserDynamic } from 'm';`,
      `function withLaterParam(a = () => platformBrowserDynamic(), platformBrowserDynamic?: () => void) { return a; }`,
      `function withLaterPatternBinding({ b = () => platformBrowserDynamic(), platformBrowserDynamic }: any) { return b; }`,
      `const withCatchPattern = () => { try {} catch ({ c = () => platformBrowserDynamic(), platformBrowserDynamic }) { return c; } };`,
      `platformBrowserDynamic().bootstrapModule(AppModule);`,
      '',
    ].join('\n');

    const output = await transformSource(source);
    expect(output).not.toContain(`from 'm'`);
    expect(output).toContain(`a = () => platformBrowserDynamic()`);
    expect(output).toContain(`b = () => platformBrowserDynamic()`);
    expect(output).toContain(`c = () => platformBrowserDynamic()`);
    expect(output).toContain(`__NgCli_bootstrap_1.platformBrowser().bootstrapModule(AppModule);`);
    expect(parseSync(defaultFilename, output).errors).toEqual([]);
  });

  it('resolves parameter decorators in the scope enclosing the function', async () => {
    const referenceCases = [
      `class Service { run(@Token(platformBrowserDynamic) value: unknown) {} }`,
      `class Service { constructor(@Token(platformBrowserDynamic) private value: unknown) {} }`,
    ];
    for (const declaration of referenceCases) {
      const output = await transformSource(
        [
          `import { platformBrowserDynamic } from 'm';`,
          declaration,
          `platformBrowserDynamic().bootstrapModule(AppModule);`,
          '',
        ].join('\n'),
      );
      expect(output)
        .withContext(declaration)
        .toContain(`import { platformBrowserDynamic } from 'm';`);
      expect(output).withContext(declaration).toContain(declaration);
      expect(output)
        .withContext(declaration)
        .toContain(`__NgCli_bootstrap_1.platformBrowser().bootstrapModule(AppModule);`);
      expect(parseSync(defaultFilename, output).errors).withContext(declaration).toEqual([]);
    }

    // The decorator is not shadowed by the parameter it decorates.
    const shadowed = await transformSource(
      [
        `import { platformBrowserDynamic } from 'm';`,
        `class Service { run(@Token(platformBrowserDynamic()) platformBrowserDynamic: () => void) { platformBrowserDynamic(); } }`,
        '',
      ].join('\n'),
    );
    expect(shadowed).not.toContain(`from 'm'`);
    expect(shadowed).toContain(`@Token(__NgCli_bootstrap_1.platformBrowser())`);
    expect(shadowed).toContain(`{ platformBrowserDynamic(); }`);
    expect(parseSync(defaultFilename, shadowed).errors).toEqual([]);
  });

  it('leaves file unchanged when platformBrowserDynamic is declared at top level or never called', async () => {
    const topLevel = `function platformBrowserDynamic() {}\nplatformBrowserDynamic();\n`;
    expect(await transformSource(topLevel)).toBe(topLevel);

    const uncalled = `import { platformBrowserDynamic } from 'm';\nexport const fn = platformBrowserDynamic;\n`;
    expect(await transformSource(uncalled)).toBe(uncalled);
  });

  it('avoids collisions with existing __NgCli_bootstrap_N identifiers', async () => {
    const source = [
      `import { platformBrowserDynamic } from 'm';`,
      `const __NgCli_bootstrap_1 = 42;`,
      `platformBrowserDynamic();`,
    ].join('\n');

    const output = await transformSource(source);
    expect(output).toContain(`import * as __NgCli_bootstrap_2 from "@angular/platform-browser";`);
    expect(output).toContain(`__NgCli_bootstrap_2.platformBrowser();`);
    expect(parseSync(defaultFilename, output).errors).toEqual([]);
  });

  it('inserts the replacement import after a leading shebang line', async () => {
    const source = [
      `#!/usr/bin/env node`,
      `import { platformBrowserDynamic } from '@angular/platform-browser-dynamic';`,
      `platformBrowserDynamic().bootstrapModule(AppModule);`,
      '',
    ].join('\n');

    const output = await transformSource(source);
    expect(output.startsWith('#!/usr/bin/env node\nimport * as __NgCli_bootstrap_1')).toBeTrue();
    expect(output).not.toContain('@angular/platform-browser-dynamic');
    expect(parseSync(defaultFilename, output).errors).toEqual([]);
  });

  it('emits an inline sourcemap with sourcesContent and remaps transpiled JavaScript sourcemaps', async () => {
    const rawSource = [
      `import { platformBrowserDynamic } from '@angular/platform-browser-dynamic';`,
      `platformBrowserDynamic().bootstrapModule(AppModule);`,
      '',
    ].join('\n');
    const rawOutput = await transformSource(rawSource, { sourcemap: true });
    const rawMap = extractInlineSourceMap(rawOutput);
    expect(rawMap.version).toBe(3);
    expect(rawMap.sources).toEqual(['main.ts']);
    expect(rawMap.sourcesContent).toEqual([rawSource]);
    expect(rawMap.mappings.length).toBeGreaterThan(0);

    const originalTs = [
      `import { platformBrowserDynamic } from '@angular/platform-browser-dynamic';`,
      `interface Unused { x: number; }`,
      `platformBrowserDynamic().bootstrapModule(AppModule);`,
      '',
    ].join('\n');
    const transpiled = ts.transpileModule(originalTs, {
      fileName: defaultFilename,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ES2022,
        inlineSourceMap: true,
        inlineSources: true,
      },
    });

    const mappedOutput = await transformSource(transpiled.outputText, {
      isJavaScript: true,
      sourcemap: true,
    });
    expect(mappedOutput).not.toContain('@angular/platform-browser-dynamic');
    expect(mappedOutput).toContain(`__NgCli_bootstrap_1.platformBrowser().bootstrapModule`);

    const remapped = extractInlineSourceMap(mappedOutput);
    expect(remapped.version).toBe(3);
    expect(remapped.sources).toEqual(['main.ts']);
    expect(remapped.sourcesContent).toEqual([originalTs]);
    expect(remapped.mappings.length).toBeGreaterThan(0);
  });
});
