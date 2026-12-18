/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { join } from 'node:path/posix';
import { parseSync } from 'oxc-parser';
import ts from 'typescript';
import { type AngularTransformOptions, transformAngularCode } from './transform';

describe('lazyRoutesTransformer', () => {
  const defaultFilename = '/project/src/dummy.ts';

  const transformSource = (
    sourceCode: string,
    options?: Partial<AngularTransformOptions> & {
      filename?: string;
      resolveModule?: (
        specifier: string,
        containingFile: string,
      ) => string | undefined | Promise<string | undefined>;
    },
  ): Promise<string> => {
    const {
      filename = defaultFilename,
      resolveModule = (specifier: string) =>
        specifier.endsWith('.ts')
          ? join('/project/src', specifier)
          : `${join('/project/src', specifier)}.ts`,
      ...transformOptions
    } = options ?? {};

    return transformAngularCode(filename, sourceCode, {
      lazyRoutes: {
        basePath: '/project/',
        resolveModule,
      },
      ...transformOptions,
    });
  };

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

  it('should return the same object when the routes array contains an empty object', async () => {
    const source = `
      const routes = [{}];
    `;

    expect(await transformSource(source)).toBe(source);
  });

  it('should return unchanged source when loadC appears without a dynamic import', async () => {
    const source = `
      const routes = [{ path: 'home', loadComponent: () => someFunction() }];
    `;

    expect(await transformSource(source)).toBe(source);
  });

  it('should return unchanged source when the code contains syntax errors', async () => {
    const source = `
      const routes = [{ path: 'home', loadComponent: () => import('./home') }];
      const broken = ;
    `;

    expect(await transformSource(source)).toBe(source);
  });

  it('should add ɵentryName property to object with loadComponent and path (Arrow function)', async () => {
    const source = `
      const routes = [
        {
          path: 'home',
          loadComponent: () => import('./home').then(m => m.HomeComponent)
        }
      ];
    `;

    const transformedCode = await transformSource(source);
    expect(transformedCode).toContain(
      `...(typeof ngServerMode !== "undefined" && ngServerMode ? { ɵentryName: "src/home.ts" } : {})`,
    );
    expect(parseSync(defaultFilename, transformedCode).errors).toEqual([]);
  });

  it('should add ɵentryName property to object with loadComponent and path (Arrow function with return)', async () => {
    const source = `
      const routes = [
        {
          path: 'home',
          loadComponent: () => {
            return import('./home').then(m => m.HomeComponent);
          }
        }
      ];
    `;

    const transformedCode = await transformSource(source);
    expect(transformedCode).toContain(
      `...(typeof ngServerMode !== "undefined" && ngServerMode ? { ɵentryName: "src/home.ts" } : {})`,
    );
    expect(parseSync(defaultFilename, transformedCode).errors).toEqual([]);
  });

  it('should add ɵentryName property to object with loadComponent and path (Arrow function without .then)', async () => {
    const source = `
      const routes = [
        {
          path: 'about',
          loadComponent: () => import('./about')
        }
      ];
    `;

    const transformedCode = await transformSource(source);
    expect(transformedCode).toContain(
      `...(typeof ngServerMode !== "undefined" && ngServerMode ? { ɵentryName: "src/about.ts" } : {})`,
    );
    expect(parseSync(defaultFilename, transformedCode).errors).toEqual([]);
  });

  it('should add ɵentryName property to object with loadComponent using return and .then', async () => {
    const source = `
      const routes = [
        {
          path: '',
          loadComponent: () => {
            return import('./home').then((m) => m.HomeComponent);
          }
        }
      ];
    `;

    const transformedCode = await transformSource(source);
    expect(transformedCode).toContain(
      `...(typeof ngServerMode !== "undefined" && ngServerMode ? { ɵentryName: "src/home.ts" } : {})`,
    );
    expect(parseSync(defaultFilename, transformedCode).errors).toEqual([]);
  });

  it('should add ɵentryName property to object with loadComponent and path (Function expression)', async () => {
    const source = `
      const routes = [
        {
          path: 'home',
          loadComponent: function () { return import('./home').then(m => m.HomeComponent) }
        }
      ];
    `;

    const transformedCode = await transformSource(source);
    expect(transformedCode).toContain(
      `...(typeof ngServerMode !== "undefined" && ngServerMode ? { ɵentryName: "src/home.ts" } : {})`,
    );
    expect(parseSync(defaultFilename, transformedCode).errors).toEqual([]);
  });

  it('should not modify unrelated object literals', async () => {
    const source = `
      const routes = [
        {
          path: 'home',
          component: HomeComponent
        }
      ];
    `;

    expect(await transformSource(source)).not.toContain('ɵentryName');
  });

  it('should ignore loadComponent without a valid import call', async () => {
    const source = `
      const routes = [
        {
          path: 'home',
          loadComponent: () => someFunction()
        }
      ];
    `;

    expect(await transformSource(source)).not.toContain('ɵentryName');
  });

  it('should ignore shorthand method syntax for loadComponent', async () => {
    const source = `
      const routes = [
        {
          path: 'home',
          loadComponent() { return import('./home'); }
        }
      ];
    `;

    expect(await transformSource(source)).not.toContain('ɵentryName');
  });

  it('should ignore unresolved module specifiers', async () => {
    const source = `
      const routes = [{ path: 'missing', loadComponent: () => import('./missing') }];
    `;

    expect(await transformSource(source, { resolveModule: () => undefined })).toBe(source);
  });

  it('should resolve paths relative to basePath', async () => {
    const source = `
      const routes = [
        {
          path: 'about',
          loadChildren: () => import('./features/about').then(m => m.AboutModule)
        }
      ];
    `;

    const transformedCode = await transformSource(source);
    expect(transformedCode).toContain(
      `...(typeof ngServerMode !== "undefined" && ngServerMode ? { ɵentryName: "src/features/about.ts" } : {})`,
    );
  });

  it('should support no-substitution template literals and escape special characters in paths', async () => {
    const source = `
      const routes = [
        {
          path: 'special',
          loadComponent: () => import(\`./my "route"\`)
        }
      ];
    `;

    const transformedCode = await transformSource(source, {
      resolveModule: () => '/project/src/my "route".ts',
    });
    expect(transformedCode).toContain(
      `...(typeof ngServerMode !== "undefined" && ngServerMode ? { ɵentryName: "src/my \\"route\\".ts" } : {})`,
    );
    expect(parseSync(defaultFilename, transformedCode).errors).toEqual([]);
  });

  it('should produce valid syntax with trailing commas and end-of-line comments', async () => {
    const source = `
      const routes = [
        {
          path: 'a',
          loadComponent: () => import('./a'), // trailing comma + comment
        },
        {
          path: 'b',
          loadComponent: () => import('./b') // comment without trailing comma
        },
      ];
    `;

    const transformedCode = await transformSource(source);
    expect(transformedCode).toContain('ɵentryName: "src/a.ts"');
    expect(transformedCode).toContain('ɵentryName: "src/b.ts"');
    expect(transformedCode).toContain('// trailing comma + comment');
    expect(transformedCode).toContain('// comment without trailing comma');
    expect(parseSync(defaultFilename, transformedCode).errors).toEqual([]);
  });

  it('should recurse into nested children routes of a matched route', async () => {
    const source = `
      const routes = [
        {
          path: 'parent',
          loadComponent: () => import('./parent'),
          children: [
            {
              path: 'child',
              loadComponent: () => import('./child')
            }
          ]
        }
      ];
    `;

    const transformedCode = await transformSource(source);
    expect(transformedCode).toContain('ɵentryName: "src/parent.ts"');
    expect(transformedCode).toContain('ɵentryName: "src/child.ts"');
    expect(parseSync(defaultFilename, transformedCode).errors).toEqual([]);
  });

  it('should emit an inline sourcemap with sourcesContent when no input map exists', async () => {
    const source = `export const routes = [{ path: 'home', loadComponent: () => import('./home') }];\n`;
    const transformedCode = await transformSource(source, { sourcemap: true });

    const map = extractInlineSourceMap(transformedCode);
    expect(map.version).toBe(3);
    expect(map.sources).toEqual(['dummy.ts']);
    expect(map.sourcesContent).toEqual([source]);
    expect(map.mappings.length).toBeGreaterThan(0);
  });

  it('should remap an existing inline sourcemap from transpiled JavaScript', async () => {
    const originalTs = [
      'interface Route { path: string; loadComponent: () => unknown; }',
      `export const routes: Route[] = [{ path: 'home', loadComponent: () => import('./home') }];`,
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

    const transformedCode = await transformSource(transpiled.outputText, {
      isJavaScript: true,
      sourcemap: true,
    });

    expect(transformedCode).toContain('ɵentryName: "src/home.ts"');
    expect(parseSync(defaultFilename, transformedCode, { lang: 'js' }).errors).toEqual([]);

    const map = extractInlineSourceMap(transformedCode);
    expect(map.version).toBe(3);
    expect(map.sources).toEqual(['dummy.ts']);
    expect(map.sourcesContent).toEqual([originalTs]);
    expect(map.mappings.length).toBeGreaterThan(0);
  });

  it('should support asynchronous resolveModule callbacks', async () => {
    const source = `export const routes = [{ path: 'async', loadComponent: () => import('./async') }];`;
    const transformedCode = await transformSource(source, {
      resolveModule: async (specifier) =>
        specifier === './async' ? '/project/src/async.ts' : undefined,
    });

    expect(transformedCode).toContain('ɵentryName: "src/async.ts"');
    expect(parseSync(defaultFilename, transformedCode).errors).toEqual([]);
  });
});
