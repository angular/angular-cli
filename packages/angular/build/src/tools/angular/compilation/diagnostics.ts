/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type { PartialMessage, PartialNote } from 'esbuild';
import { platform } from 'node:os';
import type ts from 'typescript';

/**
 * Converts TypeScript Diagnostic related information into an esbuild compatible note object.
 * Related information is a subset of a full TypeScript Diagnostic and also used for diagnostic
 * notes associated with the main Diagnostic.
 * @param info The TypeScript diagnostic relative information to convert.
 * @returns An esbuild diagnostic message as a PartialMessage object
 */
function convertTypeScriptDiagnosticInfo(
  typescript: typeof ts,
  info: ts.DiagnosticRelatedInformation,
  textPrefix?: string,
): PartialNote {
  const newLine = platform() === 'win32' ? '\r\n' : '\n';
  let text = typescript.flattenDiagnosticMessageText(info.messageText, newLine);
  if (textPrefix) {
    text = textPrefix + text;
  }

  const note: PartialNote = { text };

  if (info.file) {
    note.location = {
      file: info.file.fileName,
      length: info.length,
    };

    // Calculate the line/column location and extract the full line text that has the diagnostic
    if (info.start !== undefined) {
      const { line, character } = typescript.getLineAndCharacterOfPosition(info.file, info.start);
      note.location.line = line + 1;
      note.location.column = character;

      // The start position for the slice is the first character of the error line
      const lineStartPosition = typescript.getPositionOfLineAndCharacter(info.file, line, 0);

      // The end position for the slice is the first character of the next line or the length of
      // the entire file if the line is the last line of the file (getPositionOfLineAndCharacter
      // will error if a nonexistent line is passed).
      const { line: lastLineOfFile } = typescript.getLineAndCharacterOfPosition(
        info.file,
        Math.max(0, info.file.text.length - 1),
      );
      const lineEndPosition =
        line < lastLineOfFile
          ? typescript.getPositionOfLineAndCharacter(info.file, line + 1, 0)
          : info.file.text.length;

      note.location.lineText = info.file.text.slice(lineStartPosition, lineEndPosition).trimEnd();
    }
  }

  return note;
}

/**
 * Converts a TypeScript Diagnostic message into an esbuild compatible message object.
 * @param diagnostic The TypeScript diagnostic to convert.
 * @returns An esbuild diagnostic message as a PartialMessage object
 */
export function convertTypeScriptDiagnostic(
  typescript: typeof ts,
  diagnostic: ts.Diagnostic,
): PartialMessage {
  let codePrefix = 'TS';
  let code = `${diagnostic.code}`;

  // Custom ngtsc diagnostics are prefixed with -99 which isn't a valid TypeScript diagnostic code.
  // Strip it and mark the diagnostic as coming from Angular. Note that we can't rely on
  // `diagnostic.source`, because it isn't always produced. This is identical to:
  // https://github.com/angular/angular/blob/main/packages/compiler-cli/src/ngtsc/diagnostics/src/util.ts
  if (code.startsWith('-99')) {
    codePrefix = 'NG';
    code = code.slice(3);
  }

  const message: PartialMessage = convertTypeScriptDiagnosticInfo(
    typescript,
    diagnostic,
    `${codePrefix}${code}: `,
  );

  if (diagnostic.relatedInformation?.length) {
    message.notes = diagnostic.relatedInformation.map((info) =>
      convertTypeScriptDiagnosticInfo(typescript, info),
    );
  }

  return message;
}

// TODO: Replace these structural types with `import type` from `@angular/compiler/analysis`
// once the package version containing that entry point is adopted.
export interface DiagnosticSpan {
  start: number;
  end: number;
}

export interface NgRelatedInformation {
  filePath: string;
  span: DiagnosticSpan;
  messageText: string;
}

export interface NgDiagnostic {
  category: number;
  code: number;
  messageText: string;
  filePath?: string;
  span?: DiagnosticSpan;
  next?: string[];
  relatedInformation?: NgRelatedInformation[];
}

/**
 * Converts an Angular preprocessor diagnostic into an esbuild compatible message object without
 * requiring TypeScript.
 * @param diagnostic The preprocessor diagnostic to convert.
 * @param getFileContent Optional lookup returning the UTF-16 source text for a file path so that
 * `line`, `column`, and `lineText` can be populated from `span`.
 * @returns An esbuild diagnostic message as a PartialMessage object.
 */
export function convertNgDiagnostic(
  diagnostic: NgDiagnostic,
  getFileContent?: (filePath: string) => string | undefined,
): PartialMessage {
  const newLine = platform() === 'win32' ? '\r\n' : '\n';
  const messageText = diagnostic.next?.length
    ? [diagnostic.messageText, ...diagnostic.next].join(`${newLine}  `)
    : diagnostic.messageText;

  const message: PartialMessage = {
    text: `NG${Math.abs(diagnostic.code)}: ${messageText}`,
  };

  if (diagnostic.filePath) {
    const content = diagnostic.span ? getFileContent?.(diagnostic.filePath) : undefined;
    message.location = createLocationFromSpan(diagnostic.filePath, diagnostic.span, content);
  }

  if (diagnostic.relatedInformation?.length) {
    message.notes = diagnostic.relatedInformation.map((info) => ({
      text: info.messageText,
      location: createLocationFromSpan(info.filePath, info.span, getFileContent?.(info.filePath)),
    }));
  }

  return message;
}

function createLocationFromSpan(
  file: string,
  span: DiagnosticSpan | undefined,
  content: string | undefined,
): NonNullable<PartialMessage['location']> {
  if (span === undefined || content === undefined) {
    return { file };
  }

  const start = Math.max(0, Math.min(span.start, content.length));
  const end = Math.max(start, Math.min(span.end, content.length));

  let line = 1;
  let lineStart = 0;
  let newlineIndex = content.indexOf('\n');
  while (newlineIndex !== -1 && newlineIndex < start) {
    line++;
    lineStart = newlineIndex + 1;
    newlineIndex = content.indexOf('\n', lineStart);
  }
  const lineEnd = newlineIndex === -1 ? content.length : newlineIndex;

  // Spans are UTF-16 offsets but esbuild expects the column and length to be in UTF-8 bytes
  return {
    file,
    line,
    column: Buffer.byteLength(content.slice(lineStart, start)),
    length: Buffer.byteLength(content.slice(start, end)),
    lineText: content.slice(lineStart, lineEnd).trimEnd(),
  };
}
