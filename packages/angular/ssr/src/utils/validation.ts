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
  const url = new URL(request.url);
  validateHeaders(request, allowedHosts, disableHostCheck, url);
  validateUrl(url, allowedHosts, disableHostCheck);
}

/**
 * Validates that a given URL uses an HTTP(S) protocol, contains no credentials or disallowed
 * hostname characters, and has an allowed hostname and port.
 *
 * @param url - The URL object to validate.
 * @param allowedHosts - A set of allowed hostnames.
 * @param disableHostCheck - Whether to skip the allowed-hosts allowlist check.
 * @throws Error if the protocol is not HTTP(S), credentials or disallowed characters are present,
 * or the hostname or port is not allowed.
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
    getEffectivePort(url),
    allowedHosts,
    disableHostCheck,
    `URL with hostname "${url.hostname}"`,
  );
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
 * @param requestUrl - The URL of the request, whose port is used if the value has none.
 * @throws Error if the header value is invalid or the hostname or port is not allowed.
 */
function verifyHostAllowed(
  headerName: string,
  headerValue: string,
  allowedHosts: ReadonlySet<string>,
  disableHostCheck: boolean,
  requestUrl: URL,
): void {
  const url = `${requestUrl.protocol}//${headerValue}`;
  if (!URL.canParse(url)) {
    throw new Error(`Header "${headerName}" contains an invalid value and cannot be parsed.`);
  }

  const { hostname, port } = new URL(url);
  validateHost(
    headerValue,
    hostname,
    port || getEffectivePort(requestUrl),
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
 * @param requestUrl - The URL of the request.
 * @throws Error if any of the validated headers contain invalid values.
 */
function validateHeaders(
  request: Request,
  allowedHosts: ReadonlySet<string>,
  disableHostCheck: boolean,
  requestUrl: URL,
): void {
  const headers = request.headers;

  // `Host` is a single-value header (RFC 9110 §7.2) and must not be comma-split.
  const hostHeader = headers.get('host')?.trim();
  if (hostHeader !== undefined) {
    verifyHostAllowed('host', hostHeader, allowedHosts, disableHostCheck, requestUrl);
  }

  const xForwardedHost = getFirstHeaderValue(headers.get('x-forwarded-host'));
  if (xForwardedHost !== undefined) {
    verifyHostAllowed(
      'x-forwarded-host',
      xForwardedHost,
      allowedHosts,
      disableHostCheck,
      requestUrl,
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

/**
 * Gets the port of a URL, falling back to the default port of its protocol, which `URL` omits.
 *
 * @param url - The URL to get the port from.
 * @returns The port, or `undefined` if there is none and the protocol is not `http:` or `https:`.
 */
function getEffectivePort({ port, protocol }: URL): string | undefined {
  let effectivePort: string | undefined;

  if (port) {
    effectivePort = port;
  } else if (protocol === 'https:') {
    effectivePort = '443';
  } else if (protocol === 'http:') {
    effectivePort = '80';
  }

  return effectivePort;
}
