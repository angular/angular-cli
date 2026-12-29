/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type { PartialMessage } from 'esbuild';
import { type AngularTransformOptions, transformAngularCode } from './transform';

describe('transformAngularCode', () => {
  const filename = '/project/src/app.ts';
  const worker = `const worker = new Worker(new URL('./worker', import.meta.url));`;
  const allTransforms: AngularTransformOptions = {
    replaceBootstrap: true,
    lazyRoutes: { basePath: '/project/', resolveModule: () => undefined },
    processWebWorker: (file) => file,
  };

  describe('parse failures', () => {
    async function transform(
      code: string,
      options: AngularTransformOptions = allTransforms,
    ): Promise<{ result: string; warnings: PartialMessage[] }> {
      const warnings: PartialMessage[] = [];
      const result = await transformAngularCode(filename, code, {
        ...options,
        onParseFailure: (warning) => warnings.push(warning),
      });

      return { result, warnings };
    }

    function noteTexts(warning: PartialMessage): string[] {
      return (warning.notes ?? []).map((note) => note.text ?? '');
    }

    it('reports every candidate transform and leaves the code unchanged', async () => {
      const code = [
        `platformBrowserDynamic().bootstrapModule(AppModule);`,
        `const routes = [{ path: 'home', loadComponent: () => import('./home') }];`,
        worker,
        `const broken = ;`,
      ].join('\n');

      const { result, warnings } = await transform(code);

      expect(result).toBe(code);
      expect(warnings.length).toBe(1);
      expect(warnings[0].text).toBe(
        'Skipped Angular source transforms (JIT bootstrap, lazy routes, web worker) because the ' +
          'compiled output of the file could not be parsed.',
      );
      expect(warnings[0].location).toEqual({ file: filename });

      // One note for the parse error, one per skipped transform, and one with how to proceed.
      const notes = noteTexts(warnings[0]);
      expect(notes.length).toBe(5);
      expect(notes[1]).toContain('`platformBrowserDynamic` calls');
      expect(notes[2]).toContain('lazy-loaded routes');
      expect(notes[3]).toContain('web workers');
      expect(notes[4]).toContain('https://github.com/angular/angular-cli/issues');
    });

    it('reports only the transforms that are enabled and have candidate code', async () => {
      // The web worker transform is not enabled and the code does not contain a lazy route.
      const code = `platformBrowserDynamic().bootstrapModule(AppModule);\n${worker}\nconst broken = ;`;

      const { warnings } = await transform(code, { ...allTransforms, processWebWorker: undefined });

      expect(warnings.length).toBe(1);
      expect(warnings[0].text).toContain('(JIT bootstrap)');
      const notes = noteTexts(warnings[0]).join('\n');
      expect(notes).not.toContain('lazy-loaded routes');
      expect(notes).not.toContain('web workers');
    });

    it('does not report when no enabled transform has candidate code', async () => {
      const code = `const broken = ;`;

      const { result, warnings } = await transform(code);

      expect(result).toBe(code);
      expect(warnings).toEqual([]);
    });

    it('does not report when the code can be parsed', async () => {
      const { warnings } = await transform(worker);

      expect(warnings).toEqual([]);
    });

    it('includes the offending line of a parse error with a position marker', async () => {
      const code = `${worker}\n\t\tconst broken = ;\r\n`;

      const { warnings } = await transform(code);

      const [message, separator, excerpt, marker, ...rest] = noteTexts(warnings[0])[0].split('\n');
      expect(message).not.toBe('');
      expect(separator).toBe('');
      expect(excerpt).toBe('    const broken = ;');
      expect(marker).toBe(`${' '.repeat(excerpt.indexOf(';'))}^`);
      expect(rest).toEqual([]);
    });

    it('includes the help text of a parse error when available', async () => {
      const code = `${worker}\nconst mixed = a ?? b || c;\n`;

      const { warnings } = await transform(code);

      const lines = noteTexts(warnings[0])[0].split('\n');
      // The parser message and its help text precede the separator and excerpt.
      expect(lines.indexOf('')).toBe(2);
      expect(lines[1]).not.toBe('');
      expect(lines[3]).toBe('    const mixed = a ?? b || c;');
    });

    it('shortens a long offending line to the code surrounding the error', async () => {
      const filler = 'value, '.repeat(30);
      const code = `${worker}\nconst a = [${filler}]; const broken = ; const b = [${filler}];\n`;

      const { warnings } = await transform(code);

      const [, , excerpt, marker] = noteTexts(warnings[0])[0].split('\n');
      expect(excerpt.startsWith('    ...')).toBeTrue();
      expect(excerpt.endsWith('...')).toBeTrue();
      expect(excerpt.trim().length).toBe(86);
      expect(excerpt.slice(0, marker.length).endsWith('const broken = ;')).toBeTrue();
    });

    it('clamps the position marker to the end of the trimmed line', async () => {
      // The unclosed block is reported at EOF after the trailing whitespace.
      const code = `${worker}\nfunction unclosed() {   `;

      const { warnings } = await transform(code);

      const [, , excerpt, marker] = noteTexts(warnings[0])[0].split('\n');
      expect(excerpt).toBe('    function unclosed() {');
      expect(marker).toBe(`${' '.repeat(excerpt.length)}^`);
    });

    it('omits the excerpt when a parse error is not located on a line with code', async () => {
      // The unclosed block is reported at the end of the code which follows the last newline.
      const code = `${worker}\nfunction unclosed() {\n`;

      const { warnings } = await transform(code);

      const notes = noteTexts(warnings[0]);
      expect(notes[0]).not.toBe('');
      expect(notes[0]).not.toContain('\n');
    });
  });
});
