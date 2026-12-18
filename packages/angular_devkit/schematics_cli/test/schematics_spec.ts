/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import { main } from '../bin/schematics';

describe('schematics-cli binary', () => {
  let stdout: PassThrough, stderr: PassThrough;

  beforeEach(() => {
    stdout = new PassThrough();
    stderr = new PassThrough();
  });

  it('list-schematics works', async () => {
    const args = ['--list-schematics'];
    const res = await main({ args, stdout, stderr });
    const output = stripVTControlCharacters(stdout.read()?.toString() || '');
    expect(output).toMatch(/blank/);
    expect(output).toMatch(/schematic/);
    expect(res).toEqual(0);
  });

  it('errors when using camel case listSchematics', async () => {
    const args = ['--listSchematics'];
    await expectAsync(main({ args, stdout, stderr })).toBeRejectedWithError(
      'Unknown argument listSchematics. Did you mean list-schematics?',
    );
  });

  it('dry-run works', async () => {
    const args = ['blank', 'foo', '--dry-run'];
    const res = await main({ args, stdout, stderr });
    const output = stripVTControlCharacters(stdout.read()?.toString() || '');
    expect(output).toMatch(/CREATE foo\/README.md/);
    expect(output).toMatch(/CREATE foo\/.gitignore/);
    expect(output).toMatch(/CREATE foo\/src\/foo\/index.ts/);
    expect(output).toMatch(/CREATE foo\/src\/foo\/index_spec.ts/);
    expect(output).toMatch(/Dry run enabled./);
    expect(res).toEqual(0);
  });

  it('dry-run is default when debug mode', async () => {
    const args = ['blank', 'foo', '--debug'];
    const res = await main({ args, stdout, stderr });
    const output = stripVTControlCharacters(stdout.read()?.toString() || '');
    expect(output).toMatch(/Debug mode enabled./);
    expect(output).toMatch(/CREATE foo\/README.md/);
    expect(output).toMatch(/CREATE foo\/.gitignore/);
    expect(output).toMatch(/CREATE foo\/src\/foo\/index.ts/);
    expect(output).toMatch(/CREATE foo\/src\/foo\/index_spec.ts/);
    expect(output).toMatch(/Dry run enabled by default in debug mode./);
    expect(res).toEqual(0);
  });

  it('handles boolean CLI options with explicit inline false values', async () => {
    const args = ['blank', 'foo', '--dry-run', '--debug=false'];
    const res = await main({ args, stdout, stderr });
    const output = stripVTControlCharacters(stdout.read()?.toString() || '');
    expect(output).not.toMatch(/Debug mode enabled/);
    expect(output).toMatch(/Dry run enabled\./);
    expect(res).toEqual(0);
  });

  it('does not display help when --help=false is passed', async () => {
    const args = ['blank', 'foo', '--dry-run', '--help=false'];
    const res = await main({ args, stdout, stderr });
    const output = stripVTControlCharacters(stdout.read()?.toString() || '');
    expect(output).not.toMatch(/schematics \[collection-name:\]schematic-name/);
    expect(output).toMatch(/Dry run enabled\./);
    expect(res).toEqual(0);
  });

  it('does not list schematics when --list-schematics=false is passed', async () => {
    const args = ['blank', 'foo', '--dry-run', '--list-schematics=false'];
    const res = await main({ args, stdout, stderr });
    const output = stripVTControlCharacters(stdout.read()?.toString() || '');
    expect(output).not.toMatch(/blank/);
    expect(output).toMatch(/Dry run enabled\./);
    expect(res).toEqual(0);
  });

  it('error when no name is provided', async () => {
    const args = ['blank'];
    const res = await main({ args, stdout, stderr });
    const output = stripVTControlCharacters(stderr.read()?.toString() || '');
    expect(output).toMatch(/Error: name option is required/);
    expect(res).toEqual(1);
  });

  describe('option types', () => {
    let collectionPath: string;

    beforeEach(() => {
      collectionPath = mkdtempSync(join(tmpdir(), 'schematics-cli-'));
      mkdirSync(join(collectionPath, 'echo'));
      writeFileSync(
        join(collectionPath, 'collection.json'),
        JSON.stringify({
          schematics: {
            echo: { description: 'echo', factory: './echo/index', schema: './echo/schema.json' },
          },
        }),
      );
      writeFileSync(
        join(collectionPath, 'echo', 'schema.json'),
        JSON.stringify({
          type: 'object',
          properties: {
            text: { type: 'string' },
            list: { type: 'array', items: { type: 'string' } },
            count: { type: 'number' },
            flag: { type: 'boolean' },
            'kebab-text': { type: 'string' },
          },
        }),
      );
      writeFileSync(
        join(collectionPath, 'echo', 'index.js'),
        `exports.default = (options) => (tree, context) => {
          context.logger.info('received ' + JSON.stringify(options));
        };`,
      );
    });

    afterEach(() => {
      rmSync(collectionPath, { recursive: true, force: true });
    });

    async function run(...options: string[]): Promise<unknown> {
      const args = [`${join(collectionPath, 'collection.json')}:echo`, ...options];
      expect(await main({ args, stdout, stderr })).toEqual(0);
      const output = stripVTControlCharacters(stdout.read()?.toString() || '');

      return JSON.parse(output.match(/received (.*)/)?.[1] ?? 'null');
    }

    for (const value of ['1234', '007', '1.50', '0x1F', '1e3', '', 'true', 'false']) {
      it(`keeps '${value}' as typed for a string option`, async () => {
        expect(await run(`--text=${value}`)).toEqual(jasmine.objectContaining({ text: value }));
      });
    }

    it('keeps a value that is passed separately as typed', async () => {
      expect(await run('--text', '007')).toEqual(jasmine.objectContaining({ text: '007' }));
    });

    it('keeps the value of an option declared in kebab-case as typed', async () => {
      expect(await run('--kebab-text=007')).toEqual(jasmine.objectContaining({ kebabText: '007' }));
    });

    it('keeps the values of an array of strings as typed', async () => {
      expect(await run('--list=007', '--list=1.50')).toEqual(
        jasmine.objectContaining({ list: ['007', '1.50'] }),
      );
    });

    it('converts values of number and boolean options', async () => {
      expect(await run('--count=42', '--flag=false')).toEqual(
        jasmine.objectContaining({ count: 42, flag: false }),
      );
    });
  });
});
