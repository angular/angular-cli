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
  // Some runtimes, such as Deno, expose the request target as it was received.
  if (hasBackslashOrDotSegment(request.url)) {
    throw new Error('URL must not contain a backslash or a dot segment in its host or path.');
  }

  const url = new URL(request.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`URL with protocol "${url.protocol}" is not allowed.`);
  }

  const schemeDefaultPort = url.protocol === 'https:' ? '443' : '80';
  const requestPort = disableHostCheck ? undefined : url.port || schemeDefaultPort;
  const requestHostValidated = validateHeaders(
    request,
    allowedHosts,
    disableHostCheck,
    url,
    requestPort,
    schemeDefaultPort,
  );
  validateUrl(url, allowedHosts, disableHostCheck, requestPort, requestHostValidated);
}

/**
 * Validates that a given URL uses an HTTP(S) protocol, contains no credentials or disallowed
 * hostname characters, and has an allowed hostname and port.
 *
 * @param url - The URL object to validate.
 * @param allowedHosts - A set of allowed hostnames.
 * @param disableHostCheck - Whether to skip the allowed-hosts allowlist check.
 * @param port - The port to check, which defaults to the port of the URL or of its protocol.
 * @param hostValidated - Whether the hostname and port of the URL were already validated.
 * @throws Error if the protocol is not HTTP(S), credentials or disallowed characters are present,
 * or the hostname or port is not allowed.
 */
export function validateUrl(
  url: URL,
  allowedHosts: ReadonlySet<string>,
  disableHostCheck = false,
  port = url.port || (url.protocol === 'https:' ? '443' : '80'),
  hostValidated = false,
): void {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`URL with protocol "${url.protocol}" is not allowed.`);
  }

  if (url.username || url.password) {
    throw new Error('URL must not contain credentials.');
  }

  if (!hostValidated) {
    validateHost(
      url.hostname,
      url.hostname,
      port,
      allowedHosts,
      disableHostCheck,
      `URL with hostname "${url.hostname}"`,
    );
  }
}

/**
 * Matches a `.` or `..` path segment, in any of the spellings that the URL parser accepts.
 */
const DOT_SEGMENT_REGEX = /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i;

/**
 * Checks whether a request path or URL contains a backslash or a dot segment before its query string
 * or fragment.
 *
 * In `http:` and `https:` URLs the URL parser treats such a backslash as a `/` and removes `.` and `..`
 * segments, so `/public\..\admin` and `/admin//..` are resolved to `/admin`, while a reverse proxy or
 * a middleware may match another path. Browsers never send either.
 *
 * @param url - The request path or URL to check.
 * @returns `true` if a backslash or a dot segment appears before the first `?` or `#`, otherwise `false`.
 */
export function hasBackslashOrDotSegment(url: string): boolean {
  const queryIndex = url.indexOf('?');
  const hashIndex = url.indexOf('#');
  const suffixIndex =
    queryIndex === -1 ? hashIndex : hashIndex === -1 ? queryIndex : Math.min(queryIndex, hashIndex);
  const path = suffixIndex === -1 ? url : url.slice(0, suffixIndex);

  return path.includes('\\') || DOT_SEGMENT_REGEX.test(path);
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
 * @param requestUrl - The URL of the request.
 * @param requestPort - The port of the request URL, used if the value has its hostname and no port.
 * @param schemeDefaultPort - The default port of the request protocol, used for other values without a port.
 * @param requestHostValidated - Whether the hostname and port of the request URL were already validated.
 * @returns Whether the hostname and port of the request URL are validated.
 * @throws Error if the header value is invalid or the hostname or port is not allowed.
 */
function verifyHostAllowed(
  headerName: string,
  headerValue: string,
  allowedHosts: ReadonlySet<string>,
  disableHostCheck: boolean,
  requestUrl: URL,
  requestPort: string | undefined,
  schemeDefaultPort: string,
  requestHostValidated: boolean,
): boolean {
  if (headerValue === requestUrl.host || headerValue === requestUrl.hostname) {
    if (!requestHostValidated) {
      validateHost(
        headerValue,
        requestUrl.hostname,
        requestPort,
        allowedHosts,
        disableHostCheck,
        `Header "${headerName}" with value "${headerValue}"`,
      );
    }

    return true;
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

    return requestHostValidated;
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

  return requestHostValidated;
}

/**
 * Validates the headers of an incoming request.
 *
 * @param request - The incoming `Request` object containing the headers to validate.
 * @param allowedHosts - A set of allowed hostnames.
 * @param disableHostCheck - Whether to disable the host allowlist check.
 * @param requestUrl - The URL of the request.
 * @param requestPort - The port of the request URL.
 * @param schemeDefaultPort - The default port of the request protocol.
 * @returns Whether a header validated the hostname and port of the request URL.
 * @throws Error if any of the validated headers contain invalid values.
 */
function validateHeaders(
  request: Request,
  allowedHosts: ReadonlySet<string>,
  disableHostCheck: boolean,
  requestUrl: URL,
  requestPort: string | undefined,
  schemeDefaultPort: string,
): boolean {
  const headers = request.headers;
  let requestHostValidated = false;

  // `Host` is a single-value header (RFC 9110 §7.2) and must not be comma-split.
  const hostHeader = headers.get('host')?.trim();
  if (hostHeader !== undefined) {
    requestHostValidated = verifyHostAllowed(
      'host',
      hostHeader,
      allowedHosts,
      disableHostCheck,
      requestUrl,
      requestPort,
      schemeDefaultPort,
      requestHostValidated,
    );
  }

  const xForwardedHost = getFirstHeaderValue(headers.get('x-forwarded-host'));
  if (xForwardedHost !== undefined) {
    requestHostValidated = verifyHostAllowed(
      'x-forwarded-host',
      xForwardedHost,
      allowedHosts,
      disableHostCheck,
      requestUrl,
      requestPort,
      schemeDefaultPort,
      requestHostValidated,
    );
  }

  const forwarded = headers.get('forwarded');
  if (forwarded) {
    const forwardedParams = parseForwardedHeader(forwarded);
    if (forwardedParams.host !== undefined) {
      requestHostValidated = verifyHostAllowed(
        'Forwarded "host"',
        forwardedParams.host,
        allowedHosts,
        disableHostCheck,
        requestUrl,
        requestPort,
        schemeDefaultPort,
        requestHostValidated,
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

  return requestHostValidated;
}
