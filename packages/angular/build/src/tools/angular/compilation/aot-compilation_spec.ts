/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import assert from 'node:assert';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { initializeHash } from '../../../utils/hash';
import type { AngularHostOptions } from '../angular-host';
import { DiagnosticModes } from './angular-compilation';
import { AotCompilation } from './aot-compilation';

describe('AotCompilation', () => {
  let tempRoot: string;

  beforeAll(async () => {
    // The compiler plugin initializes the hash utility before any compilation; diagnostics use it.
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

  async function createProject(): Promise<string> {
    const projectDir = await mkdtemp(join(tempRoot, 'project-'));
    await writeFile(
      join(projectDir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'ES2022',
          moduleResolution: 'bundler',
          isolatedModules: true,
          skipLibCheck: true,
          noLib: true,
          types: [],
        },
        files: ['main.ts'],
      }),
    );
    await writeFile(join(projectDir, 'a.ts'), `export const a = 'a';\n`);
    await writeFile(join(projectDir, 'b.ts'), `export const b = 'b';\n`);
    await writeFile(join(projectDir, 'c.ts'), `export const c = 'c';\n`);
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

  // The diagnostic modes the compiler plugin requests when type checking is disabled
  // (`NG_BUILD_TYPE_CHECK=0`): semantic and template diagnostics are skipped.
  const diagnosticModesWithoutTypeChecking = DiagnosticModes.All & ~DiagnosticModes.Semantic;

  /** Emits like the builder with type checking disabled, returns the emitted file names. */
  async function emitWithoutTypeChecking(compilation: AotCompilation): Promise<string[]> {
    const emitted = [...(await compilation.emitAffectedFiles())];
    await compilation.diagnoseFiles(diagnosticModesWithoutTypeChecking);

    return emitted.map(({ filename }) => basename(filename)).sort();
  }

  it('only re-emits modified files on rebuild when type checking is disabled', async () => {
    // With `NG_BUILD_TYPE_CHECK=0` the builder skips semantic and template diagnostics, the only
    // place ngtsc persists its analyzed incremental state. It must still carry over to the next
    // rebuild.
    const projectDir = await createProject();
    const tsconfig = join(projectDir, 'tsconfig.json');
    const compilation = new AotCompilation(/* browserOnlyBuild */ true);

    await compilation.initialize(tsconfig, hostOptions());
    expect(await emitWithoutTypeChecking(compilation)).toEqual(['a.ts', 'b.ts', 'c.ts', 'main.ts']);

    const modifiedFile = join(projectDir, 'b.ts');
    await writeFile(modifiedFile, `export const b = 'changed';\n`);
    await compilation.initialize(tsconfig, hostOptions(new Set([modifiedFile])));

    expect(await emitWithoutTypeChecking(compilation)).toEqual(['b.ts']);

    await compilation.close?.();
  });
});
