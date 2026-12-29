/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import assert from 'node:assert';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTranslationLoader } from './load-translations';

describe('createTranslationLoader', () => {
  let tempDir: string;

  beforeEach(async () => {
    const baseTmpDir = process.env['TEST_TMPDIR'];
    assert(baseTmpDir, 'TEST_TMPDIR is not set');
    tempDir = await mkdtemp(join(baseTmpDir, 'angular-translations-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  async function writeXliff(name: string, target?: string): Promise<string> {
    const path = join(tempDir, name);
    await writeFile(
      path,
      `<xliff version="1.2">
        <file target-language="fr">
          <body>
            <trans-unit id="account">
              <source>My account</source>
              ${target === undefined ? '' : `<target>${target}</target>`}
            </trans-unit>
          </body>
        </file>
      </xliff>`,
    );

    return path;
  }

  it('reports parse errors only for the affected translation file', async () => {
    const load = await createTranslationLoader();
    const invalid = load(await writeXliff('invalid.xlf', 'My {title} account'));
    const valid = load(await writeXliff('valid.xlf', 'Mon compte'));

    expect(invalid.diagnostics.hasErrors).toBeTrue();
    expect(valid.diagnostics.messages).toEqual([]);
    expect(valid.translations['account'].text).toBe('Mon compte');
  });

  it('reports a missing target as a warning and retains the source text', async () => {
    const load = await createTranslationLoader();
    const result = load(await writeXliff('missing-target.xlf'));

    expect(result.diagnostics.messages).toEqual([
      { type: 'warning', message: jasmine.stringMatching(/Missing <target>/) },
    ]);
    expect(result.translations['account'].text).toBe('My account');
  });
});
