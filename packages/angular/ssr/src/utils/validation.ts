/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

/**
 * Common X-Forwarded-* headers.
 */
const X_FORWARDED_HEADERS = new Set([
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-port',
  'x-forwarded-proto',
  'x-forwarded-prefix',
]);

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
 * Regular expression to validate that the prefix is valid.
 */
const VALID_PREFIX_REGEX = /^\/([a-z0-9_-]+\/)*[a-z0-9_-]*$/i;

/**
 * Logs a bad-request validation error and creates a plain-text `400 Bad Request` response.
 *
 * @param url - The request URL string to include in the server error log.
 * @param error - The validation error that was thrown.
 * @param responseBody - Optional response body text; defaults to `error.message`.
 * @returns A `Response` object with status `400`.
 */
export function createBadRequestResponse(
  url: string,
  error: unknown,
  responseBody?: string,
): Response {
  const errorMessage = error instanceof Error ? error.message : String(error);
  // eslint-disable-next-line no-console
  console.error(
    `ERROR: Bad Request ("${url}").\n` +
      errorMessage +
      '\n\nFor more information, see https://angular.dev/best-practices/security#preventing-server-side-request-forgery-ssrf',
  );

  return new Response(responseBody ?? errorMessage, {
    status: 400,
    statusText: 'Bad Request',
    headers: { 'Content-Type': 'text/plain' },
  });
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
 * Validates that a given URL has no backslash, ASCII control character or dot segment in its host
 * or path, no fragment and no leading or trailing space, uses an HTTP(S) protocol, contains no
 * credentials or disallowed hostname characters, and has an allowed hostname.
 *
 * @param url - The URL to validate, as it was received.
 * @param allowedHosts - A set of allowed hostnames.
 * @param disableHostCheck - Whether to skip the allowed-hosts allowlist check.
 * @returns The parsed URL.
 * @throws Error if the URL contains a backslash, a control character, a dot segment, a fragment or
 * a leading or trailing space, the protocol is not HTTP(S), credentials or disallowed characters
 * are present, or the hostname is not in the allowlist.
 */
export function validateUrl(
  url: string,
  allowedHosts: ReadonlySet<string>,
  disableHostCheck = false,
): URL {
  // Checked before parsing, as the URL parser rewrites them.
  if (hasBackslashOrDotSegment(url)) {
    throw new Error('URL must not contain a backslash or a dot segment in its host or path.');
  }

  const parsedUrl = new URL(url);
  const { protocol, hostname } = parsedUrl;
  if (protocol !== 'http:' && protocol !== 'https:') {
    throw new Error(`URL with protocol "${protocol}" is not allowed.`);
  }

  if (parsedUrl.username || parsedUrl.password) {
    throw new Error('URL must not contain credentials.');
  }

  validateHost(
    hostname,
    hostname,
    allowedHosts,
    disableHostCheck,
    `URL with hostname "${hostname}"`,
  );

  return parsedUrl;
}

/**
 * Matches a request path or URL that has no backslash, ASCII control character or dot segment
 * (`.` or `..`, also spelled with `%2e`) before its query string, no `#`, and no leading or
 * trailing space outside its query string. A segment cannot contain a `/`, so the match takes
 * linear time.
 */
const VALID_URL_PATH_REGEX =
  // eslint-disable-next-line no-control-regex, max-len
  /^(?! )(?!(?:\.|%2e){1,2}(?:[/?]|$))[^?#/\\\x00-\x1f\x7f]*(?:\/(?!(?:\.|%2e){1,2}(?:[/?]|$))[^?#/\\\x00-\x1f\x7f]*)*(?:\?[^#]*$|(?<! )$)/i;

/**
 * Checks whether a request path or URL contains a backslash, an ASCII control character or a dot
 * segment before its query string, a `#`, or a leading or trailing space outside its query string.
 *
 * In `http:` and `https:` URLs the URL parser treats such a backslash as a `/`, removes tabs,
 * newlines and these spaces, resolves `.` and `..` segments, and ends the path at a `#`, so
 * `/public\..\admin` and `/admin#/../public` become `/admin`, and `/admin//..` becomes `/admin/`,
 * while a reverse proxy or a middleware may match another path. Browsers never send any of them,
 * and a request target has no fragment (RFC 9112 §3.2).
 *
 * @param url - The request path or URL to check.
 * @returns `true` if a backslash, a control character or a dot segment appears before the first
 * `?`, or the value has a `#` or such a leading or trailing space, otherwise `false`.
 */
export function hasBackslashOrDotSegment(url: string): boolean {
  return !VALID_URL_PATH_REGEX.test(url);
}

/**
 * Sanitizes the proxy headers of a request by removing unallowed `X-Forwarded-*` headers.
 * If no headers need to be removed, the original request is returned without cloning.
 *
 * @param request - The incoming `Request` object to sanitize.
 * @param trustProxyHeaders - A set of allowed proxy headers.
 * @returns An object containing the sanitized request, or the original request if no changes were needed.
 */
export function sanitizeRequestHeaders(
  request: Request,
  trustProxyHeaders: ReadonlySet<string>,
): { request: Request; deoptToCSR: boolean } {
  const keysToDelete: string[] = [];
  let deoptToCSR = false;

  for (const [key] of request.headers) {
    const lowerKey = key.toLowerCase();
    if (lowerKey.startsWith('x-forwarded-') && !isProxyHeaderAllowed(lowerKey, trustProxyHeaders)) {
      // eslint-disable-next-line no-console
      console.warn(
        `Received "${key}" header but "trustProxyHeaders" was not set up to allow it.\n` +
          `For more information, see https://angular.dev/best-practices/security#configuring-trusted-proxy-headers`,
      );
      deoptToCSR = true;
      keysToDelete.push(key);
    }
  }

  if (keysToDelete.length === 0) {
    return { request, deoptToCSR };
  }

  const clonedReq = new Request(request, {
    signal: request.signal,
    // Hand the body stream over. Otherwise the new request pipes it into a new stream, which starts
    // reading it, and a body that nothing else reads is left half-read.
    body: request.body,
    // Required by Node.js for a stream body, but not part of the DOM `RequestInit` type.
    duplex: 'half',
  } as RequestInit);

  const headers = clonedReq.headers;
  for (const key of keysToDelete) {
    headers.delete(key);
  }

  return { request: clonedReq, deoptToCSR };
}

/**
 * Validates a host value against the valid host character allowlist and the allowed-hosts set.
 *
 * @param rawHost - The raw host string to check against `VALID_HOST_REGEX`.
 * @param parsedHostname - The normalized hostname extracted from a parsed `URL`.
 * @param allowedHosts - A set of allowed hostnames.
 * @param disableHostCheck - Whether to skip the allowed-hosts allowlist check.
 * @param errorPrefix - Context prefix for thrown error messages.
 * @throws Error if the host contains disallowed characters or the hostname is not in the allowlist.
 */
function validateHost(
  rawHost: string,
  parsedHostname: string,
  allowedHosts: ReadonlySet<string>,
  disableHostCheck: boolean,
  errorPrefix: string,
): void {
  if (!VALID_HOST_REGEX.test(rawHost)) {
    throw new Error(`${errorPrefix} contains characters that are not allowed.`);
  }

  if (!disableHostCheck && !isHostAllowed(parsedHostname, allowedHosts)) {
    throw new Error(`${errorPrefix} is not allowed.`);
  }
}

/**
 * Validates a specific host header value against the allowed hosts.
 *
 * @param headerName - The name of the header to validate (e.g., 'host', 'x-forwarded-host').
 * @param headerValue - The value of the header to validate.
 * @param allowedHosts - A set of allowed hostnames.
 * @param disableHostCheck - Whether to skip the allowed-hosts allowlist check (syntax is still validated).
 * @throws Error if the header value is invalid or the hostname is not in the allowlist.
 */
function verifyHostAllowed(
  headerName: string,
  headerValue: string,
  allowedHosts: ReadonlySet<string>,
  disableHostCheck: boolean,
): void {
  const url = `http://${headerValue}`;
  if (!URL.canParse(url)) {
    throw new Error(`Header "${headerName}" contains an invalid value and cannot be parsed.`);
  }

  validateHost(
    headerValue,
    new URL(url).hostname,
    allowedHosts,
    disableHostCheck,
    `Header "${headerName}" with value "${headerValue}"`,
  );
}

/**
 * Checks if the hostname is allowed.
 * @param hostname - The hostname to check.
 * @param allowedHosts - A set of allowed hostnames.
 * @returns `true` if the hostname is allowed, `false` otherwise.
 */
function isHostAllowed(hostname: string, allowedHosts: ReadonlySet<string>): boolean {
  if (allowedHosts.has('*') || allowedHosts.has(hostname)) {
    return true;
  }

  for (const allowedHost of allowedHosts) {
    if (!allowedHost.startsWith('*.')) {
      continue;
    }

    const domain = allowedHost.slice(1);
    if (hostname.endsWith(domain)) {
      return true;
    }
  }

  return false;
}

/**
 * Validates the headers of an incoming request.
 *
 * @param request - The incoming `Request` object containing the headers to validate.
 * @param allowedHosts - A set of allowed hostnames.
 * @param disableHostCheck - Whether to disable the host check.
 * @throws Error if any of the validated headers contain invalid values.
 */
export function validateHeaders(
  request: Request,
  allowedHosts: ReadonlySet<string>,
  disableHostCheck: boolean,
): void {
  const headers = request.headers;

  // `Host` is a single-value header (RFC 9110 §7.2) and must not be comma-split.
  const hostHeader = headers.get('host')?.trim();
  if (hostHeader !== undefined) {
    verifyHostAllowed('host', hostHeader, allowedHosts, disableHostCheck);
  }

  const xForwardedHost = getFirstHeaderValue(headers.get('x-forwarded-host'));
  if (xForwardedHost !== undefined) {
    verifyHostAllowed('x-forwarded-host', xForwardedHost, allowedHosts, disableHostCheck);
  }

  const xForwardedPort = getFirstHeaderValue(headers.get('x-forwarded-port'));
  if (xForwardedPort && !VALID_PORT_REGEX.test(xForwardedPort)) {
    throw new Error('Header "x-forwarded-port" must be a numeric value.');
  }

  const xForwardedProto = getFirstHeaderValue(headers.get('x-forwarded-proto'));
  if (xForwardedProto !== undefined && !VALID_PROTO_REGEX.test(xForwardedProto)) {
    throw new Error('Header "x-forwarded-proto" must be either "http" or "https".');
  }

  const xForwardedPrefix = getFirstHeaderValue(headers.get('x-forwarded-prefix'));
  if (xForwardedPrefix && !VALID_PREFIX_REGEX.test(xForwardedPrefix)) {
    throw new Error(
      'Header "x-forwarded-prefix" is invalid. It must start with a "/" and contain ' +
        'only alphanumeric characters, hyphens, and underscores, separated by single slashes.',
    );
  }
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
  return trustProxyHeaders.has(headerName.toLowerCase());
}

/**
 * Normalizes the `trustProxyHeaders` option to a consistent representation.
 * @param trustProxyHeaders The input `trustProxyHeaders` value.
 * @returns A `Set<string>` of normalized header names.
 */
export function normalizeTrustProxyHeaders(
  trustProxyHeaders: boolean | readonly string[] | undefined,
): ReadonlySet<string> {
  if (trustProxyHeaders === undefined) {
    return new Set(['x-forwarded-host', 'x-forwarded-proto']);
  }

  if (trustProxyHeaders === false) {
    return new Set();
  }

  if (trustProxyHeaders === true) {
    return X_FORWARDED_HEADERS;
  }

  return new Set(trustProxyHeaders.map((h) => h.toLowerCase()));
}
