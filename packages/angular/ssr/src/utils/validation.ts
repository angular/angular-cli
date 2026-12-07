/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { ɵisHostAllowed as isHostAllowed } from '@angular/platform-server';
import { getFirstHeaderValue, isProxyHeaderAllowed, parseForwardedHeader } from './headers';

/**
 * Regular expression to detect disallowed delimiter or whitespace characters in a host value.
 */
const DISALLOWED_HOST_CHARS_REGEX = /[/?#@\\,;\s]/;

/**
 * Regular expression to validate that the port is a numeric value.
 */
const VALID_PORT_REGEX = /^\d+$/;

/**
 * Regular expression to validate that the protocol is either http or https (case-insensitive).
 */
const VALID_PROTO_REGEX = /^https?$/i;

/**
 * Regular expression to validate that the prefix is valid. Validates that the prefix is a valid path prefix and nothing else.
 * It validates that the prefix starts with a forward slash and contains only letters, numbers, hyphens, underscores and forward slashes.
 */
const VALID_PREFIX_REGEX = /^\/([a-z0-9_-]+\/)*[a-z0-9_-]*$/i;

/**
 * Validates a request.
 *
 * @param request - The incoming `Request` object to validate.
 * @param allowedHosts - A set of allowed hostnames.
 * @param disableHostCheck - Whether to disable the host check.
 * @throws Error if any of the validated headers or the request URL contain invalid values.
 */
export function validateRequest(
  request: Request,
  allowedHosts: ReadonlySet<string>,
  disableHostCheck: boolean,
): void {
  validateHeaders(request, allowedHosts, disableHostCheck);

  const url = new URL(request.url);
  if (disableHostCheck) {
    validateUrlSchemeAndCredentials(url);
  } else {
    validateUrl(url, allowedHosts);
  }
}

/**
 * Validates that a given URL uses an allowed protocol, contains no credentials,
 * and has an allowed hostname.
 *
 * @param url - The URL object to validate.
 * @param allowedHosts - A set of allowed hostnames.
 * @throws Error if the protocol is not HTTP(S), credentials are present, or the hostname is not in the allowlist.
 */
export function validateUrl(url: URL, allowedHosts: ReadonlySet<string>): void {
  validateUrlSchemeAndCredentials(url);

  const { hostname } = url;
  if (!isHostAllowed(hostname, allowedHosts)) {
    throw new Error(`URL with hostname "${hostname}" is not allowed.`);
  }
}

/**
 * Validates that a URL uses an HTTP or HTTPS protocol, does not include credentials,
 * and does not contain disallowed characters in its hostname.
 *
 * @param url - The URL object to validate.
 * @throws Error if the protocol is not `http:` or `https:`, credentials are present,
 * or the hostname contains disallowed characters.
 */
function validateUrlSchemeAndCredentials(url: URL): void {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`URL with protocol "${url.protocol}" is not allowed.`);
  }

  if (url.username || url.password) {
    throw new Error('URL must not contain credentials.');
  }

  if (DISALLOWED_HOST_CHARS_REGEX.test(url.hostname)) {
    throw new Error(
      `URL with hostname "${url.hostname}" contains characters that are not allowed.`,
    );
  }
}

/**
 * Sanitizes the proxy headers of a request by removing unallowed `X-Forwarded-*` headers.
 * If no headers need to be removed, the original request is returned unchanged.
 *
 * @param request - The incoming `Request` object to sanitize.
 * @param trustProxyHeaders - A set of allowed proxy headers.
 * @returns The sanitized request, or the original request if no changes were needed.
 */
export function sanitizeRequestHeaders(
  request: Request,
  trustProxyHeaders: ReadonlySet<string>,
): Request {
  let headersDeleted = false;
  const headers = new Headers();

  for (const [key, value] of request.headers) {
    const lowerKey = key.toLowerCase();
    const isProxyHeader = lowerKey === 'forwarded' || lowerKey.startsWith('x-forwarded-');
    if (isProxyHeader && !isProxyHeaderAllowed(lowerKey, trustProxyHeaders)) {
      // eslint-disable-next-line no-console
      console.warn(
        `Received "${key}" header but "trustProxyHeaders" was not set up to allow it.\n` +
          `For more information, see https://angular.dev/best-practices/security#configuring-trusted-proxy-headers`,
      );
      headersDeleted = true;
    } else {
      headers.set(key, value);
    }
  }

  return headersDeleted
    ? new Request(request, {
        headers,
      })
    : request;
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

  const { hostname, pathname, search, hash, username, password } = new URL(url);
  if (
    DISALLOWED_HOST_CHARS_REGEX.test(headerValue) ||
    pathname !== '/' ||
    search ||
    hash ||
    username ||
    password
  ) {
    throw new Error(
      `Header "${headerName}" with value "${headerValue}" contains characters that are not allowed.`,
    );
  }

  if (!disableHostCheck && !isHostAllowed(hostname, allowedHosts)) {
    throw new Error(`Header "${headerName}" with value "${headerValue}" is not allowed.`);
  }
}

/**
 * Validates the headers of an incoming request.
 *
 * @param request - The incoming `Request` object containing the headers to validate.
 * @param allowedHosts - A set of allowed hostnames.
 * @param disableHostCheck - Whether to disable the host check.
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
  if (forwarded !== null) {
    const forwardedParams = parseForwardedHeader(forwarded);
    if (forwardedParams.host !== undefined) {
      verifyHostAllowed('Forwarded "host"', forwardedParams.host, allowedHosts, disableHostCheck);
    }
    if (forwardedParams.proto !== undefined && !VALID_PROTO_REGEX.test(forwardedParams.proto)) {
      throw new Error('Header "forwarded" proto parameter must be either "http" or "https".');
    }
  }

  const xForwardedPort = getFirstHeaderValue(headers.get('x-forwarded-port'));
  if (xForwardedPort !== undefined && !VALID_PORT_REGEX.test(xForwardedPort)) {
    throw new Error('Header "x-forwarded-port" must be a numeric value.');
  }

  const xForwardedProto = getFirstHeaderValue(headers.get('x-forwarded-proto'));
  if (xForwardedProto !== undefined && !VALID_PROTO_REGEX.test(xForwardedProto)) {
    throw new Error('Header "x-forwarded-proto" must be either "http" or "https".');
  }

  const xForwardedPrefix = getFirstHeaderValue(headers.get('x-forwarded-prefix'));
  if (xForwardedPrefix !== undefined && !VALID_PREFIX_REGEX.test(xForwardedPrefix)) {
    throw new Error(
      'Header "x-forwarded-prefix" is invalid. It must start with a "/" and contain ' +
        'only alphanumeric characters, hyphens, and underscores, separated by single slashes.',
    );
  }
}
