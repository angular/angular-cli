/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { ɵisHostAllowed as isHostAllowed } from '@angular/platform-server';
import {
  VALID_HOST_REGEX,
  VALID_PORT_REGEX,
  VALID_PROTO_REGEX,
  getFirstHeaderValue,
  hasExplicitPort,
  isProxyHeaderAllowed,
  parseForwardedHeader,
} from './headers';

/**
 * Regular expression to validate that the prefix is valid. Validates that the prefix is a valid path prefix and nothing else.
 * It validates that the prefix starts with a forward slash and contains only letters, numbers, hyphens, underscores and forward slashes.
 */
const VALID_PREFIX_REGEX = /^\/([a-z0-9_-]+\/)*[a-z0-9_-]*$/i;

/**
 * The maximum number of untrusted proxy header names listed in the warning.
 */
const MAX_UNTRUSTED_PROXY_HEADERS_IN_WARNING = 10;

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
 * Validates that a given URL has no backslash, ASCII control character or dot segment in its host
 * or path, no fragment and no leading or trailing space, uses an HTTP(S) protocol, contains no
 * credentials or disallowed hostname characters, and has an allowed hostname and port.
 *
 * @param url - The URL to validate, as it was received.
 * @param allowedHosts - A set of allowed hostnames.
 * @param disableHostCheck - Whether to skip the allowed-hosts allowlist check.
 * @returns The parsed URL.
 * @throws Error if the URL contains a backslash, a control character, a dot segment, a fragment or
 * a leading or trailing space, the protocol is not HTTP(S), credentials or disallowed characters
 * are present, or the hostname or port is not allowed.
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
    parsedUrl.port || (protocol === 'https:' ? '443' : '80'),
    allowedHosts,
    disableHostCheck,
    `URL with hostname "${hostname}"`,
  );

  return parsedUrl;
}

/**
 * Matches a request path or URL that has no backslash, ASCII control character or dot segment
 * (`.` or `..`, also spelled with `%2e`) before its query string, no `#`, and no leading or
 * trailing space outside its query string. An encoded slash (`%2f`) or backslash (`%5c`) separates
 * segments like the character itself, and a `;` ends a segment, as it starts a matrix parameter. The
 * lookahead runs once and tries every position once, so the match takes linear time.
 */
const VALID_URL_PATH_REGEX =
  // eslint-disable-next-line no-control-regex
  /^(?! )(?![^?#]*(?:^|\/|%2f|%5c)(?:\.|%2e){1,2}(?:[/?;]|%2f|%5c|$))[^?#\\\x00-\x1f\x7f]*(?:\?[^#]*$|(?<! )$)/i;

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
 * An encoded slash or backslash separates segments too, and a `;` ends one. The URL parser and
 * browsers keep such paths as they are.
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
 * If no headers need to be removed, the original request is returned unchanged.
 *
 * @param request - The incoming `Request` object to sanitize.
 * @param trustProxyHeaders - A set of allowed proxy headers.
 * @param warn - Whether to log a warning listing the removed headers.
 * @returns The sanitized request, or the original request if no changes were needed.
 */
export function sanitizeRequestHeaders(
  request: Request,
  trustProxyHeaders: ReadonlySet<string>,
  warn = true,
): Request {
  let headersDeleted = false;
  const untrustedHeaders: string[] | undefined = warn ? [] : undefined;
  const headers = new Headers();

  for (const [key, value] of request.headers) {
    const lowerKey = key.toLowerCase();
    const isProxyHeader = lowerKey === 'forwarded' || lowerKey.startsWith('x-forwarded-');
    if (isProxyHeader && !isProxyHeaderAllowed(lowerKey, trustProxyHeaders)) {
      headersDeleted = true;
      untrustedHeaders?.push(key);
    } else {
      headers.set(key, value);
    }
  }

  if (headersDeleted && untrustedHeaders) {
    const listedHeaders = untrustedHeaders.slice(0, MAX_UNTRUSTED_PROXY_HEADERS_IN_WARNING);
    const remainingCount = untrustedHeaders.length - listedHeaders.length;

    // eslint-disable-next-line no-console
    console.warn(
      `Received proxy headers that "trustProxyHeaders" was not set up to allow: "${listedHeaders.join('", "')}"` +
        (remainingCount > 0 ? ` and ${remainingCount} more` : '') +
        '.\nUntrusted proxy headers are removed from every request, and this warning is not shown again.\n' +
        `For more information, see https://angular.dev/best-practices/security#configuring-trusted-proxy-headers`,
    );
  }

  return headersDeleted
    ? new Request(request, {
        headers,
        // Hand the body stream over. Otherwise the new request pipes it into a new stream, which starts
        // reading it, and a body that nothing else reads is left half-read.
        body: request.body,
        // Required by Node.js for a stream body, but not part of the DOM `RequestInit` type.
        duplex: 'half',
      } as RequestInit)
    : request;
}

/**
 * Validates a host value against the valid host character allowlist and the allowed-hosts set.
 *
 * @param rawHost - The raw host string to check against `VALID_HOST_REGEX`.
 * @param parsedHostname - The normalized hostname extracted from a parsed `URL`.
 * @param port - The port to check against port-qualified entries of the allowlist.
 * @param allowedHosts - A set of allowed hostnames.
 * @param disableHostCheck - Whether to skip the allowed-hosts allowlist check.
 * @param errorPrefix - Context prefix for thrown error messages.
 * @throws Error if the host contains disallowed characters or the hostname or port is not allowed.
 */
function validateHost(
  rawHost: string,
  parsedHostname: string,
  port: string | undefined,
  allowedHosts: ReadonlySet<string>,
  disableHostCheck: boolean,
  errorPrefix: string,
): void {
  if (!VALID_HOST_REGEX.test(rawHost)) {
    throw new Error(`${errorPrefix} contains characters that are not allowed.`);
  }

  if (!disableHostCheck && !isHostAllowed(parsedHostname, allowedHosts, port)) {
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
 * @param requestUrl - The URL of the request, which is already validated.
 * @param requestPort - The port of the request URL, used if the value has its hostname and no port.
 * @param schemeDefaultPort - The default port of the request protocol, used for other values without a port.
 * @throws Error if the header value is invalid or the hostname or port is not allowed.
 */
function verifyHostAllowed(
  headerName: string,
  headerValue: string,
  allowedHosts: ReadonlySet<string>,
  disableHostCheck: boolean,
  requestUrl: URL,
  requestPort: string,
  schemeDefaultPort: string,
): void {
  if (headerValue === requestUrl.host || headerValue === requestUrl.hostname) {
    // The hostname and port of the request URL are already validated.
    return;
  }

  const rawUrl = `http://${headerValue}`;
  if (disableHostCheck) {
    if (!URL.canParse(rawUrl)) {
      throw new Error(`Header "${headerName}" contains an invalid value and cannot be parsed.`);
    }

    validateHost(
      headerValue,
      '',
      undefined,
      allowedHosts,
      true,
      `Header "${headerName}" with value "${headerValue}"`,
    );

    return;
  }

  const parsed = URL.parse(rawUrl);
  if (!parsed) {
    throw new Error(`Header "${headerName}" contains an invalid value and cannot be parsed.`);
  }

  // `URL` omits the default port of `http:`, so an explicit `:80` (or `:080`) leaves `port` empty.
  const port = hasExplicitPort(headerValue)
    ? parsed.port || '80'
    : parsed.hostname === requestUrl.hostname
      ? requestPort
      : schemeDefaultPort;

  validateHost(
    headerValue,
    parsed.hostname,
    port,
    allowedHosts,
    false,
    `Header "${headerName}" with value "${headerValue}"`,
  );
}

/**
 * Validates the headers of an incoming request.
 *
 * @param request - The incoming `Request` object containing the headers to validate.
 * @param requestUrl - The URL of the request, as returned by `validateUrl`.
 * @param allowedHosts - A set of allowed hostnames.
 * @param disableHostCheck - Whether to disable the host allowlist check.
 * @throws Error if any of the validated headers contain invalid values.
 */
export function validateHeaders(
  request: Request,
  requestUrl: URL,
  allowedHosts: ReadonlySet<string>,
  disableHostCheck: boolean,
): void {
  const headers = request.headers;
  const schemeDefaultPort = requestUrl.protocol === 'https:' ? '443' : '80';
  const requestPort = requestUrl.port || schemeDefaultPort;

  // `Host` is a single-value header (RFC 9110 §7.2) and must not be comma-split.
  const hostHeader = headers.get('host')?.trim();
  if (hostHeader !== undefined) {
    verifyHostAllowed(
      'host',
      hostHeader,
      allowedHosts,
      disableHostCheck,
      requestUrl,
      requestPort,
      schemeDefaultPort,
    );
  }

  const xForwardedHost = getFirstHeaderValue(headers.get('x-forwarded-host'));
  if (xForwardedHost !== undefined) {
    verifyHostAllowed(
      'x-forwarded-host',
      xForwardedHost,
      allowedHosts,
      disableHostCheck,
      requestUrl,
      requestPort,
      schemeDefaultPort,
    );
  }

  const forwarded = headers.get('forwarded');
  if (forwarded) {
    const forwardedParams = parseForwardedHeader(forwarded);
    if (forwardedParams.host !== undefined) {
      verifyHostAllowed(
        'Forwarded "host"',
        forwardedParams.host,
        allowedHosts,
        disableHostCheck,
        requestUrl,
        requestPort,
        schemeDefaultPort,
      );
    }
    if (forwardedParams.proto !== undefined && !VALID_PROTO_REGEX.test(forwardedParams.proto)) {
      throw new Error('Header "forwarded" proto parameter must be either "http" or "https".');
    }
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
