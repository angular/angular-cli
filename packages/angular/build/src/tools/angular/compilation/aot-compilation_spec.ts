/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type * as ng from '@angular/compiler-cli';
import assert from 'node:assert';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { initializeHash } from '../../../utils/hash';
import type { AngularHostOptions } from '../angular-host';
import { DiagnosticModes } from './angular-compilation';
import { AotCompilation } from './aot-compilation';
import { TypeScriptCompilation } from './typescript-compilation';

describe('AotCompilation', () => {
  let tempRoot: string;

  beforeAll(async () => {
    // The compiler plugin initializes the hash utility before any compilation; the Angular
    // compiler host uses it to version source files and resource names.
    await initializeHash();

    const baseTmpDir = process.env['TEST_TMPDIR'];
    assert(baseTmpDir, 'TEST_TMPDIR is not set');
    tempRoot = await mkdtemp(join(baseTmpDir, 'angular-cli-aot-compilation-test-'));
  });

  afterAll(async () => {
    if (tempRoot) {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  async function createProject(isolatedModules = true): Promise<string> {
    const projectDir = await mkdtemp(join(tempRoot, 'project-'));
    await writeFile(
      join(projectDir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'ES2022',
          moduleResolution: 'bundler',
          isolatedModules,
          skipLibCheck: true,
          lib: ['es2022'],
          types: [],
        },
        files: ['main.ts'],
      }),
    );
    // Explicit type annotations keep the declaration signatures stable when a value changes, so
    // only the modified file itself is affected by a rebuild.
    await writeFile(join(projectDir, 'a.ts'), `export const a: string = 'a';\n`);
    await writeFile(join(projectDir, 'b.ts'), `export const b: string = 'b';\n`);
    await writeFile(join(projectDir, 'c.ts'), `export const c: string = 'c';\n`);
    await writeFile(
      join(projectDir, 'main.ts'),
      `import { a } from './a';\nimport { b } from './b';\nimport { c } from './c';\nexport const all = [a, b, c];\n`,
    );

    return projectDir;
  }

  function hostOptions(modifiedFiles?: Set<string>): AngularHostOptions {
    return {
      modifiedFiles,
      transformStylesheet: async () => null,
      processWebWorker: () => '',
    };
  }

  /** Modifies a project file and rebuilds the compilation with it as the only modified file. */
  async function modifyAndRebuild(
    compilation: AotCompilation,
    projectDir: string,
    fileName: string,
    contents: string,
  ): Promise<void> {
    const modifiedFile = join(projectDir, fileName);
    await writeFile(modifiedFile, contents);
    await compilation.initialize(
      join(projectDir, 'tsconfig.json'),
      hostOptions(new Set([modifiedFile])),
    );
  }

  // The diagnostic modes the compiler plugin requests when type checking is disabled
  // (`NG_BUILD_TYPE_CHECK=0`): semantic and template diagnostics are skipped. `useTypeChecking`
  // is evaluated once at module load, so this only simulates `NG_BUILD_TYPE_CHECK=0` at the
  // `diagnoseFiles` layer, which is where ngtsc would otherwise persist its incremental state.
  const diagnosticModesWithoutTypeChecking = DiagnosticModes.All & ~DiagnosticModes.Semantic;

  /** Emits like the builder with the given diagnostic modes, returns the emitted file names. */
  async function emit(compilation: AotCompilation, modes: DiagnosticModes): Promise<string[]> {
    const emitted = [...compilation.emitAffectedFiles()];
    const diagnostics = await compilation.diagnoseFiles(modes);
    expect(diagnostics.errors).toBeUndefined();

    return emitted.map(({ filename }) => basename(filename)).sort();
  }

  for (const isolatedModules of [true, false]) {
    describe(`with isolatedModules: ${isolatedModules}`, () => {
      it('only re-emits modified files on consecutive rebuilds when type checking is disabled', async () => {
        // With `NG_BUILD_TYPE_CHECK=0` the builder skips semantic and template diagnostics, the
        // only place ngtsc persists its analyzed incremental state. It must still carry over to
        // every following rebuild, including the emits recorded during the previous rebuild.
        const projectDir = await createProject(isolatedModules);
        const compilation = new AotCompilation(/* browserOnlyBuild */ true);

        await compilation.initialize(join(projectDir, 'tsconfig.json'), hostOptions());
        expect(await emit(compilation, diagnosticModesWithoutTypeChecking)).toEqual([
          'a.ts',
          'b.ts',
          'c.ts',
          'main.ts',
        ]);

        await modifyAndRebuild(compilation, projectDir, 'b.ts', `export const b: string = 'b2';\n`);
        expect(await emit(compilation, diagnosticModesWithoutTypeChecking)).toEqual(['b.ts']);

        await modifyAndRebuild(compilation, projectDir, 'c.ts', `export const c: string = 'c2';\n`);
        expect(await emit(compilation, diagnosticModesWithoutTypeChecking)).toEqual(['c.ts']);
      });
    });
  }

  it('retains prior type-check results across a rebuild without affected files', async () => {
    // Capture the Angular program created by each `initialize()` call to inspect its compiler.
    const { NgtscProgram } = await TypeScriptCompilation.loadCompilerCli();
    const getTsProgramSpy = spyOn(NgtscProgram.prototype, 'getTsProgram').and.callThrough();

    const projectDir = await createProject();
    const tsconfig = join(projectDir, 'tsconfig.json');
    const compilation = new AotCompilation(/* browserOnlyBuild */ true);

    await compilation.initialize(tsconfig, hostOptions());
    expect(await emit(compilation, DiagnosticModes.All)).toEqual([
      'a.ts',
      'b.ts',
      'c.ts',
      'main.ts',
    ]);

    // A rebuild without any affected TypeScript files does not request template diagnostics.
    await compilation.initialize(tsconfig, hostOptions(new Set([tsconfig])));
    expect(await emit(compilation, DiagnosticModes.All)).toEqual([]);

    await modifyAndRebuild(compilation, projectDir, 'b.ts', `export const b: string = 'b2';\n`);

    // Jasmine types the call receiver as `ThisType`, so it needs a cast to the actual program.
    const angularProgram = getTsProgramSpy.calls.mostRecent().object as unknown as ng.NgtscProgram;
    const { incrementalCompilation } = angularProgram.compiler;
    const tsProgram = angularProgram.getTsProgram();
    const unchangedFile = tsProgram.getSourceFile(join(projectDir, 'a.ts'));
    const modifiedFile = tsProgram.getSourceFile(join(projectDir, 'b.ts'));
    assert(unchangedFile && modifiedFile, 'Source files are missing from the program');

    expect(incrementalCompilation.priorTypeCheckingResultsFor(unchangedFile)).not.toBeNull();
    expect(incrementalCompilation.priorTypeCheckingResultsFor(modifiedFile)).toBeNull();

    expect(await emit(compilation, DiagnosticModes.All)).toEqual(['b.ts']);
  });
});
