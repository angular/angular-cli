/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

/**
 * Internal sentinel string representing a wildcard rule to trust all proxy headers.
 */
const TRUST_ALL_PROXY_HEADERS = '*';

/**
 * Regular expression to detect disallowed delimiter or whitespace characters in a host value.
 */
export const DISALLOWED_HOST_CHARS_REGEX = /[/?#@\\,;\s]/;

/**
 * Regular expression to validate that the port is a numeric value.
 */
export const VALID_PORT_REGEX = /^\d+$/;

/**
 * Regular expression to validate that the protocol is either http or https (case-insensitive).
 */
export const VALID_PROTO_REGEX = /^https?$/i;

/**
 * RFC 9110 Section 5.6.2 `tchar` pattern matching a single HTTP token character.
 */
const TOKEN_CHAR_REGEX = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]$/;

/**
 * Parser states for the leftmost RFC 7239 `forwarded-element`.
 */
enum ForwardedParserState {
  KeyStart,
  Key,
  KeyEnd,
  ValueStart,
  ValueUnquoted,
  ValueQuoted,
  ValueQuotedEscape,
  ValueEnd,
}

/**
 * Extracts the first value from a multi-value header string.
 *
 * @param value - A string or an array of strings representing the header values.
 *                If it's a string, values are expected to be comma-separated.
 * @returns The first trimmed value from the multi-value header, or `undefined` if the input is invalid or empty.
 *
 * @example
 * ```typescript
 * getFirstHeaderValue("value1, value2, value3"); // "value1"
 * getFirstHeaderValue(["value1", "value2"]); // "value1"
 * getFirstHeaderValue(undefined); // undefined
 * ```
 */
export function getFirstHeaderValue(
  value: string | string[] | undefined | null,
): string | undefined {
  return value?.toString().split(',', 1)[0]?.trim();
}

/**
 * Checks if a specific proxy header is allowed.
 *
 * @param headerName - The name of the proxy header to check.
 * @param trustProxyHeaders - A set of allowed proxy headers.
 * @returns `true` if the header is allowed, `false` otherwise.
 */
export function isProxyHeaderAllowed(
  headerName: string,
  trustProxyHeaders: ReadonlySet<string>,
): boolean {
  return (
    trustProxyHeaders.has(TRUST_ALL_PROXY_HEADERS) ||
    trustProxyHeaders.has(headerName.toLowerCase())
  );
}

/**
 * Normalizes the `trustProxyHeaders` option to a consistent representation.
 * @param trustProxyHeaders The input `trustProxyHeaders` value.
 * @returns A `Set<string>` of normalized header names.
 */
export function normalizeTrustProxyHeaders(
  trustProxyHeaders: boolean | readonly string[] | undefined,
): ReadonlySet<string> {
  if (!trustProxyHeaders) {
    return new Set();
  }

  if (trustProxyHeaders === true) {
    return new Set([TRUST_ALL_PROXY_HEADERS]);
  }

  const normalizedTrustedProxyHeaders = new Set<string>();
  for (const header of trustProxyHeaders) {
    const lowerHeader = header.toLowerCase();
    if (lowerHeader === TRUST_ALL_PROXY_HEADERS) {
      throw new Error(
        `"${TRUST_ALL_PROXY_HEADERS}" is not allowed as a value for the "trustProxyHeaders" option.`,
      );
    }
    const isValid = lowerHeader === 'forwarded' || lowerHeader.startsWith('x-forwarded-');
    if (!isValid) {
      throw new Error(
        `"${header}" is not a valid proxy header. Trusted proxy headers must be "forwarded" or start with "x-forwarded-".`,
      );
    }
    normalizedTrustedProxyHeaders.add(lowerHeader);
  }

  return normalizedTrustedProxyHeaders;
}

/**
 * Parses the standard `Forwarded` header (RFC 7239).
 * It extracts the parameters from the first (leftmost) element in the header.
 *
 * @param headerValue - The value of the `Forwarded` header (string, array of strings, or nullish).
 * @returns A null-prototype record of lowercase parameter names to their values.
 * @throws Error if the leftmost `forwarded-element` is malformed or contains duplicate parameters.
 */
export function parseForwardedHeader(
  headerValue: string | string[] | null | undefined,
): Record<string, string> {
  const params: Record<string, string> = Object.create(null);
  if (!headerValue) {
    return params;
  }

  const rawHeader = Array.isArray(headerValue) ? headerValue.join(', ') : headerValue;
  if (!rawHeader) {
    return params;
  }

  let state = ForwardedParserState.KeyStart;
  let currentKey = '';
  let currentValue = '';

  for (const char of rawHeader) {
    switch (state) {
      case ForwardedParserState.KeyStart:
        if (char === ' ' || char === '\t' || char === ';') {
          continue;
        }
        if (char === ',') {
          return params;
        }
        if (char === '=') {
          throw new Error('Malformed "Forwarded" header: missing parameter name before "=".');
        }
        if (!TOKEN_CHAR_REGEX.test(char)) {
          throw new Error(
            `Malformed "Forwarded" header: invalid character "${char}" in parameter name.`,
          );
        }
        currentKey = char;
        state = ForwardedParserState.Key;
        break;

      case ForwardedParserState.Key:
        if (char === ' ' || char === '\t') {
          state = ForwardedParserState.KeyEnd;
        } else if (char === '=') {
          currentValue = '';
          state = ForwardedParserState.ValueStart;
        } else if (char === ';') {
          // Ignore parameter without a value (no "=").
          currentKey = '';
          state = ForwardedParserState.KeyStart;
        } else if (char === ',') {
          return params;
        } else if (!TOKEN_CHAR_REGEX.test(char)) {
          throw new Error(
            `Malformed "Forwarded" header: invalid character "${char}" in parameter name.`,
          );
        } else {
          currentKey += char;
        }
        break;

      case ForwardedParserState.KeyEnd:
        if (char === ' ' || char === '\t') {
          continue;
        }
        if (char === '=') {
          currentValue = '';
          state = ForwardedParserState.ValueStart;
        } else if (char === ';') {
          // Ignore parameter without a value (no "=").
          currentKey = '';
          state = ForwardedParserState.KeyStart;
        } else if (char === ',') {
          return params;
        } else {
          throw new Error(
            `Malformed "Forwarded" header: unexpected character "${char}" after parameter name "${currentKey}".`,
          );
        }
        break;

      case ForwardedParserState.ValueStart:
        if (char === ' ' || char === '\t') {
          continue;
        }
        if (char === ';') {
          addParam(currentKey, '', params);
          currentKey = '';
          currentValue = '';
          state = ForwardedParserState.KeyStart;
        } else if (char === ',') {
          addParam(currentKey, '', params);

          return params;
        } else if (char === '"') {
          currentValue = '';
          state = ForwardedParserState.ValueQuoted;
        } else if (char === '\\' || char === '=' || isControlChar(char)) {
          throw new Error(
            `Malformed "Forwarded" header: invalid character "${char}" in parameter "${currentKey}" value.`,
          );
        } else {
          currentValue = char;
          state = ForwardedParserState.ValueUnquoted;
        }
        break;

      case ForwardedParserState.ValueUnquoted:
        if (char === ' ' || char === '\t') {
          state = ForwardedParserState.ValueEnd;
        } else if (char === ';') {
          addParam(currentKey, currentValue, params);
          currentKey = '';
          currentValue = '';
          state = ForwardedParserState.KeyStart;
        } else if (char === ',') {
          addParam(currentKey, currentValue, params);

          return params;
        } else if (char === '"' || char === '\\' || char === '=' || isControlChar(char)) {
          throw new Error(
            `Malformed "Forwarded" header: invalid character "${char}" in parameter "${currentKey}" value.`,
          );
        } else {
          currentValue += char;
        }
        break;

      case ForwardedParserState.ValueQuoted:
        if (char === '\\') {
          state = ForwardedParserState.ValueQuotedEscape;
        } else if (char === '"') {
          state = ForwardedParserState.ValueEnd;
        } else if (isControlChar(char)) {
          throw new Error(
            `Malformed "Forwarded" header: invalid control character in parameter "${currentKey}" quoted value.`,
          );
        } else {
          currentValue += char;
        }
        break;

      case ForwardedParserState.ValueQuotedEscape:
        if (isControlChar(char)) {
          throw new Error(
            `Malformed "Forwarded" header: invalid control character in parameter "${currentKey}" escape sequence.`,
          );
        }
        currentValue += char;
        state = ForwardedParserState.ValueQuoted;
        break;

      case ForwardedParserState.ValueEnd:
        if (char === ' ' || char === '\t') {
          continue;
        }
        if (char === ';') {
          addParam(currentKey, currentValue, params);
          currentKey = '';
          currentValue = '';
          state = ForwardedParserState.KeyStart;
        } else if (char === ',') {
          addParam(currentKey, currentValue, params);

          return params;
        } else {
          throw new Error(
            `Malformed "Forwarded" header: unexpected character "${char}" after parameter "${currentKey}" value.`,
          );
        }
        break;
    }
  }

  if (state === ForwardedParserState.ValueQuotedEscape) {
    throw new Error(
      `Malformed "Forwarded" header: unterminated escape sequence in parameter "${currentKey}" value.`,
    );
  }

  if (state === ForwardedParserState.ValueQuoted) {
    throw new Error(
      `Malformed "Forwarded" header: unclosed quoted string in parameter "${currentKey}" value.`,
    );
  }

  if (
    state === ForwardedParserState.ValueStart ||
    state === ForwardedParserState.ValueUnquoted ||
    state === ForwardedParserState.ValueEnd
  ) {
    addParam(currentKey, currentValue, params);
  }

  return params;
}

/**
 * Checks whether a character is an ASCII control character other than horizontal tab (`\t`).
 */
function isControlChar(char: string): boolean {
  const code = char.charCodeAt(0);

  return (code < 0x20 && code !== 0x09) || code === 0x7f;
}

/**
 * Adds a parameter to the null-prototype params object, rejecting duplicate parameter names.
 *
 * @param key - The parameter name.
 * @param value - The parameter value.
 * @param params - The null-prototype object storing parsed parameters.
 */
function addParam(key: string, value: string, params: Record<string, string>): void {
  const lowerKey = key.toLowerCase();
  if (lowerKey in params) {
    throw new Error(`Malformed "Forwarded" header: duplicate parameter "${lowerKey}".`);
  }

  params[lowerKey] = value;
}
