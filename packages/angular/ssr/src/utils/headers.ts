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
 * Regular expression to allowlist valid host values (DNS hostnames, IPv4, or bracketed IPv6
 * literals, with an optional numeric port).
 */
export const VALID_HOST_REGEX = /^(?:[a-zA-Z0-9._-]+|\[[0-9a-fA-F:.]+\])(?::\d+)?$/;

/**
 * Regular expression to validate that the port is a numeric value.
 */
export const VALID_PORT_REGEX = /^\d+$/;

/**
 * Regular expression to validate that the protocol is either http or https (case-insensitive).
 */
export const VALID_PROTO_REGEX = /^https?$/i;

/**
 * RFC 9110 Section 5.6.2 HTTP `token` pattern for `Forwarded` parameter names.
 */
const TOKEN_REGEX = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * Characters disallowed in unquoted `Forwarded` parameter values (quotes, backslashes, whitespace).
 */
const INVALID_UNQUOTED_VALUE_REGEX = /["\\\s]/;

/**
 * ASCII control characters other than horizontal tab (`\t`).
 */
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_REGEX = /[\x00-\x08\x0a-\x1f\x7f]/;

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
 * Checks whether a host value, such as `example.com:8080` or `[::1]:4200`, includes a port.
 *
 * @param host - The host value to check.
 * @returns `true` if the host includes a port, `false` otherwise.
 */
export function hasExplicitPort(host: string): boolean {
  return host.startsWith('[') ? host.includes(']:') : host.includes(':');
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
 * @throws Error if the leftmost `forwarded-element` is malformed or contains duplicate `host` or `proto` parameters.
 */
export function parseForwardedHeader(
  headerValue: string | string[] | null | undefined,
): Record<string, string> {
  const params: Record<string, string> = Object.create(null);
  const raw = Array.isArray(headerValue) ? headerValue.join(', ') : headerValue;
  if (!raw) {
    return params;
  }

  const len = raw.length;
  let i = 0;

  while (i < len) {
    while (i < len && (raw[i] === ' ' || raw[i] === '\t' || raw[i] === ';')) {
      i++;
    }
    if (i >= len || raw[i] === ',') {
      break;
    }

    const keyStart = i;
    while (i < len && raw[i] !== '=' && raw[i] !== ';' && raw[i] !== ',') {
      i++;
    }
    const key = sliceTrimmedOws(raw, keyStart, i).toLowerCase();
    if (!TOKEN_REGEX.test(key)) {
      throw new Error(`Malformed "Forwarded" header: invalid parameter name "${key}".`);
    }

    if (raw[i] !== '=') {
      // Ignore bare parameter without a value (no "=").
      if (raw[i] === ',') {
        break;
      }
      i++;
      continue;
    }

    i++; // consume '='
    while (i < len && (raw[i] === ' ' || raw[i] === '\t')) {
      i++;
    }

    let value: string;
    if (raw[i] === '"') {
      i++; // consume opening '"'
      let segmentStart = i;
      let closed = false;
      value = '';

      while (i < len) {
        const ch = raw[i];
        if (ch === '"') {
          value = segmentStart === i && value === '' ? '' : value + raw.slice(segmentStart, i);
          i++;
          closed = true;
          break;
        }
        if (ch === '\\') {
          if (i + 1 >= len) {
            throw new Error(
              `Malformed "Forwarded" header: unterminated escape sequence in parameter "${key}" value.`,
            );
          }
          value += raw.slice(segmentStart, i) + raw[i + 1];
          i += 2;
          segmentStart = i;
        } else {
          i++;
        }
      }

      if (!closed) {
        throw new Error(
          `Malformed "Forwarded" header: unclosed quoted string in parameter "${key}" value.`,
        );
      }

      while (i < len && (raw[i] === ' ' || raw[i] === '\t')) {
        i++;
      }
      if (i < len && raw[i] !== ';' && raw[i] !== ',') {
        throw new Error(
          `Malformed "Forwarded" header: unexpected character "${raw[i]}" after parameter "${key}" value.`,
        );
      }
    } else {
      const valueStart = i;
      while (i < len && raw[i] !== ';' && raw[i] !== ',') {
        i++;
      }
      value = sliceTrimmedOws(raw, valueStart, i);
      if (INVALID_UNQUOTED_VALUE_REGEX.test(value)) {
        throw new Error(`Malformed "Forwarded" header: invalid value for parameter "${key}".`);
      }
    }

    if (CONTROL_CHAR_REGEX.test(value)) {
      throw new Error(
        `Malformed "Forwarded" header: invalid control character in parameter "${key}" value.`,
      );
    }

    if (key in params) {
      if (key === 'host' || key === 'proto') {
        throw new Error(`Malformed "Forwarded" header: duplicate parameter "${key}".`);
      }
    } else {
      params[key] = value;
    }

    if (raw[i] === ',') {
      break;
    }
    i++; // consume ';'
  }

  return params;
}

/**
 * Slices `input[start..end]` with leading and trailing HTTP OWS (`' '` and `'\t'`) trimmed.
 */
function sliceTrimmedOws(input: string, start: number, end: number): string {
  while (start < end && (input[start] === ' ' || input[start] === '\t')) {
    start++;
  }
  while (end > start && (input[end - 1] === ' ' || input[end - 1] === '\t')) {
    end--;
  }

  return input.slice(start, end);
}
