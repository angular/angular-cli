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
 * Validates a request.
 *
 * @param request - The incoming `Request` object to validate.
 * @param allowedHosts - A set of allowed hostnames.
 * @param disableHostCheck - Whether to disable the host allowlist check.
 * @throws Error if any of the validated headers or the request URL contain invalid values.
 */
export function validateRequest(
  request: Request,
  allowedHosts: ReadonlySet<string>,
  disableHostCheck: boolean,
): void {
  validateHeaders(request, allowedHosts, disableHostCheck);
  validateUrl(new URL(request.url), allowedHosts, disableHostCheck);
}

/**
 * Validates that a given URL uses an HTTP(S) protocol, contains no credentials or disallowed
 * hostname characters, and has an allowed hostname.
 *
 * @param url - The URL object to validate.
 * @param allowedHosts - A set of allowed hostnames.
 * @param disableHostCheck - Whether to skip the allowed-hosts allowlist check.
 * @throws Error if the protocol is not HTTP(S), credentials or disallowed characters are present,
 * or the hostname is not in the allowlist.
 */
export function validateUrl(
  url: URL,
  allowedHosts: ReadonlySet<string>,
  disableHostCheck = false,
): void {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`URL with protocol "${url.protocol}" is not allowed.`);
  }

  if (url.username || url.password) {
    throw new Error('URL must not contain credentials.');
  }

  validateHost(
    url.hostname,
    url.hostname,
    allowedHosts,
    disableHostCheck,
    `URL with hostname "${url.hostname}"`,
  );
}

/**
 * Checks whether a request path or URL contains a backslash before its query string or fragment.
 *
 * The URL parser treats such a backslash as a `/` in `http:` and `https:` URLs, so `/public\..\admin`
 * is resolved to `/admin`, while a reverse proxy may match the raw path. Browsers never send one.
 *
 * @param url - The request path or URL to check.
 * @returns `true` if a backslash appears before the first `?` or `#`, otherwise `false`.
 */
export function hasBackslashBeforeQuery(url: string): boolean {
  const backslashIndex = url.indexOf('\\');
  if (backslashIndex === -1) {
    return false;
  }

  const queryIndex = url.indexOf('?');
  const hashIndex = url.indexOf('#');
  const suffixIndex =
    queryIndex === -1 ? hashIndex : hashIndex === -1 ? queryIndex : Math.min(queryIndex, hashIndex);

  return suffixIndex === -1 || backslashIndex < suffixIndex;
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
      })
    : request;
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
 * Validates the headers of an incoming request.
 *
 * @param request - The incoming `Request` object containing the headers to validate.
 * @param allowedHosts - A set of allowed hostnames.
 * @param disableHostCheck - Whether to disable the host allowlist check.
 * @throws Error if any of the validated headers contain invalid values.
 */
function validateHeaders(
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

  const forwarded = headers.get('forwarded');
  if (forwarded) {
    const forwardedParams = parseForwardedHeader(forwarded);
    if (forwardedParams.host !== undefined) {
      verifyHostAllowed('Forwarded "host"', forwardedParams.host, allowedHosts, disableHostCheck);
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
