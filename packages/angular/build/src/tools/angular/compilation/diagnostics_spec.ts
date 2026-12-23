/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { platform } from 'node:os';
import ts from 'typescript';
import { type NgDiagnostic, convertNgDiagnostic, convertTypeScriptDiagnostic } from './diagnostics';

describe('convertTypeScriptDiagnostic', () => {
  it('populates line, column, and lineText when diagnostic or relatedInformation starts at offset 0', () => {
    const sourceFile = ts.createSourceFile(
      '/src/app/app.component.ts',
      'const invalid: number = "string";\nconst secondLine = 2;\n',
      ts.ScriptTarget.Latest,
    );
    const templateFile = ts.createSourceFile(
      '/src/app/app.component.html',
      '<unknown-element></unknown-element>\n<div>Valid</div>\n',
      ts.ScriptTarget.Latest,
    );

    const diagnostic: ts.Diagnostic = {
      category: ts.DiagnosticCategory.Error,
      code: -998001,
      file: templateFile,
      start: 0,
      length: 17,
      messageText: "'unknown-element' is not a known element.",
      relatedInformation: [
        {
          category: ts.DiagnosticCategory.Message,
          code: 0,
          file: sourceFile,
          start: 0,
          length: 5,
          messageText: 'Error occurs in the template of component AppComponent.',
        },
      ],
    };

    const result = convertTypeScriptDiagnostic(ts, diagnostic);

    expect(result.text).toBe("NG8001: 'unknown-element' is not a known element.");
    expect(result.location).toEqual({
      file: '/src/app/app.component.html',
      length: 17,
      line: 1,
      column: 0,
      lineText: '<unknown-element></unknown-element>',
    });

    expect(result.notes).toEqual([
      {
        text: 'Error occurs in the template of component AppComponent.',
        location: {
          file: '/src/app/app.component.ts',
          length: 5,
          line: 1,
          column: 0,
          lineText: 'const invalid: number = "string";',
        },
      },
    ]);
  });

  it('does not throw a TypeScript Debug Failure when diagnostic is reported on an empty file', () => {
    const emptyFile = ts.createSourceFile('/src/empty.ts', '', ts.ScriptTarget.Latest);

    const diagnosticAtZero: ts.Diagnostic = {
      category: ts.DiagnosticCategory.Error,
      code: 2306,
      file: emptyFile,
      start: 0,
      length: 0,
      messageText: "File '/src/empty.ts' is not a module.",
    };

    expect(() => convertTypeScriptDiagnostic(ts, diagnosticAtZero)).not.toThrow();
    expect(convertTypeScriptDiagnostic(ts, diagnosticAtZero)).toEqual({
      text: "TS2306: File '/src/empty.ts' is not a module.",
      location: {
        file: '/src/empty.ts',
        length: 0,
        line: 1,
        column: 0,
        lineText: '',
      },
    });

    const diagnosticPastEnd: ts.Diagnostic = {
      category: ts.DiagnosticCategory.Error,
      code: 1005,
      file: emptyFile,
      start: 1,
      length: 0,
      messageText: 'Unexpected end of text.',
    };

    expect(() => convertTypeScriptDiagnostic(ts, diagnosticPastEnd)).not.toThrow();
    expect(convertTypeScriptDiagnostic(ts, diagnosticPastEnd).location).toEqual({
      file: '/src/empty.ts',
      length: 0,
      line: 1,
      column: 1,
      lineText: '',
    });
  });
});

describe('convertNgDiagnostic', () => {
  it('converts a diagnostic with a span, negative code, and related information', () => {
    const files = new Map([
      ['/src/app/app.html', '<unknown-element></unknown-element>\n<div>Valid</div>\n'],
      ['/src/app/app.ts', 'const a = 1;\r\nconst invalid = 2;\r\n'],
    ]);
    const diagnostic: NgDiagnostic = {
      category: 1,
      code: -8001,
      filePath: '/src/app/app.html',
      span: { start: 0, end: 17 },
      messageText: "'unknown-element' is not a known element.",
      relatedInformation: [
        {
          filePath: '/src/app/app.ts',
          span: { start: 20, end: 27 },
          messageText: 'Error occurs in the template of component AppComponent.',
        },
      ],
    };

    expect(convertNgDiagnostic(diagnostic, (file) => files.get(file))).toEqual({
      text: "NG8001: 'unknown-element' is not a known element.",
      location: {
        file: '/src/app/app.html',
        line: 1,
        column: 0,
        length: 17,
        lineText: '<unknown-element></unknown-element>',
      },
      notes: [
        {
          text: 'Error occurs in the template of component AppComponent.',
          location: {
            file: '/src/app/app.ts',
            line: 2,
            column: 6,
            length: 7,
            lineText: 'const invalid = 2;',
          },
        },
      ],
    });
  });

  it('flattens chained messages from next', () => {
    const newLine = platform() === 'win32' ? '\r\n' : '\n';
    const result = convertNgDiagnostic({
      category: 1,
      code: 2003,
      messageText: 'No suitable injection token for parameter.',
      next: ['Consider using the @Inject decorator.'],
    });

    expect(result).toEqual({
      text:
        `NG2003: No suitable injection token for parameter.${newLine}` +
        '  Consider using the @Inject decorator.',
    });
  });

  it('converts UTF-16 spans to byte columns and lengths', () => {
    const prefix = 'const icon = "🚀é"; const ';
    const unicode = `// 🚀\n${prefix}bäd = 1;`;
    const badStart = unicode.indexOf('bäd');
    expect(
      convertNgDiagnostic(
        {
          category: 1,
          code: 1001,
          filePath: '/src/icon.ts',
          span: { start: badStart, end: badStart + 3 },
          messageText: 'Invalid.',
        },
        () => unicode,
      ).location,
    ).toEqual({
      file: '/src/icon.ts',
      line: 2,
      column: Buffer.byteLength(prefix),
      length: 4,
      lineText: `${prefix}bäd = 1;`,
    });
  });

  it('handles empty files and out-of-range offsets', () => {
    expect(
      convertNgDiagnostic(
        {
          category: 1,
          code: 9900,
          filePath: '/src/short.ts',
          span: { start: 2, end: 20 },
          messageText: 'Unexpected EOF.',
        },
        () => 'abcd',
      ).location,
    ).toEqual({
      file: '/src/short.ts',
      line: 1,
      column: 2,
      length: 2,
      lineText: 'abcd',
    });

    expect(
      convertNgDiagnostic(
        {
          category: 1,
          code: 9900,
          filePath: '/src/empty.ts',
          span: { start: 10, end: 10 },
          messageText: 'Unexpected EOF.',
        },
        () => '',
      ).location,
    ).toEqual({
      file: '/src/empty.ts',
      line: 1,
      column: 0,
      length: 0,
      lineText: '',
    });
  });

  it('omits line and column when span or file content is unavailable', () => {
    const getFileContent = jasmine.createSpy('getFileContent').and.returnValue(undefined);

    expect(
      convertNgDiagnostic(
        { category: 1, code: 9900, filePath: '/src/app.ts', messageText: 'Failed to load.' },
        getFileContent,
      ),
    ).toEqual({
      text: 'NG9900: Failed to load.',
      location: { file: '/src/app.ts' },
    });
    expect(getFileContent).not.toHaveBeenCalled();

    expect(
      convertNgDiagnostic(
        {
          category: 0,
          code: 8113,
          filePath: '/src/app.ts',
          span: { start: 0, end: 4 },
          messageText: 'Unused import.',
        },
        getFileContent,
      ),
    ).toEqual({
      text: 'NG8113: Unused import.',
      location: { file: '/src/app.ts' },
    });
  });
});
