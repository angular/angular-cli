/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import type { Http2ServerRequest } from 'node:http2';
import {
  getFirstHeaderValue,
  isProxyHeaderAllowed,
  normalizeTrustProxyHeaders,
  parseForwardedHeader,
} from '../../src/utils/headers';

/**
 * A set containing all the pseudo-headers defined in the HTTP/2 specification.
 *
 * This set can be used to filter out pseudo-headers from a list of headers,
 * as they are not allowed to be set directly using the `Node.js` Undici API or
 * the web `Headers` API.
 */
const HTTP2_PSEUDO_HEADERS: ReadonlySet<string> = new Set([
  ':method',
  ':scheme',
  ':authority',
  ':path',
  ':status',
]);

/**
 * Regular expression to validate that the protocol is either http or https (case-insensitive).
 */
const VALID_PROTO_REGEX = /^https?$/i;

/**
 * Regular expression to validate that the port is a numeric value.
 */
const VALID_PORT_REGEX = /^\d+$/;

/**
 * Regular expression matching characters that are not permitted in a host/authority value.
 */
const INVALID_HOST_CHARS_REGEX = /[\s,/?#\\@]/;

/**
 * Converts a Node.js `IncomingMessage` or `Http2ServerRequest` into a
 * Web Standard `Request` object.
 *
 * This function adapts the Node.js request objects to a format that can
 * be used by web platform APIs.
 *
 * @param nodeRequest - The Node.js request object (`IncomingMessage` or `Http2ServerRequest`) to convert.
 * @param trustProxyHeaders - A boolean or an array of proxy headers to trust when constructing the request URL.
 *
 * @remarks
 * When `trustProxyHeaders` is enabled, headers such as `Forwarded`, `X-Forwarded-Host`,
 * `X-Forwarded-Proto`, and `X-Forwarded-Port` must be strictly validated and stripped or overwritten
 * at a higher infrastructure level (e.g., at the reverse proxy or API gateway) before reaching the
 * application. Note that `Forwarded` takes precedence over `X-Forwarded-*` headers when both are
 * allowed.
 *
 * @returns A Web Standard `Request` object.
 */
export function createWebRequestFromNodeRequest(
  nodeRequest: IncomingMessage | Http2ServerRequest,
  trustProxyHeaders?: boolean | readonly string[],
): Request {
  const trustProxyHeadersNormalized = normalizeTrustProxyHeaders(trustProxyHeaders);
  const requestUrl = createRequestUrl(nodeRequest, trustProxyHeadersNormalized);
  const { headers, method = 'GET' } = nodeRequest;
  const withBody = method !== 'GET' && method !== 'HEAD';
  const referrer = headers.referer && URL.canParse(headers.referer) ? headers.referer : undefined;
  const controller = new AbortController();
  if (nodeRequest.aborted) {
    controller.abort();
  } else {
    const onAbort = () => controller.abort();
    nodeRequest.once('aborted', onAbort);
    nodeRequest.once('close', () => nodeRequest.off('aborted', onAbort));
  }

  return new Request(requestUrl, {
    method,
    signal: controller.signal,
    headers: createRequestHeaders(headers),
    body: withBody ? nodeRequest : undefined,
    duplex: withBody ? 'half' : undefined,
    referrer,
  });
}

/**
 * Creates a `Headers` object from Node.js `IncomingHttpHeaders`.
 *
 * @param nodeHeaders - The Node.js `IncomingHttpHeaders` object to convert.
 * @returns A `Headers` object containing the converted headers.
 */
function createRequestHeaders(nodeHeaders: IncomingHttpHeaders): Headers {
  const headers = new Headers();

  for (const [name, value] of Object.entries(nodeHeaders)) {
    if (HTTP2_PSEUDO_HEADERS.has(name)) {
      continue;
    }

    if (typeof value === 'string') {
      headers.append(name, value);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(name, item);
      }
    }
  }

  return headers;
}

/**
 * Creates a `URL` object from a Node.js `IncomingMessage`, taking into account the protocol, host, and port.
 *
 * @param nodeRequest - The Node.js `IncomingMessage` or `Http2ServerRequest` object to extract URL information from.
 * @param trustProxyHeaders - A set of allowed proxy headers.
 *
 * @remarks
 * When `trustProxyHeaders` is enabled, headers such as `Forwarded`, `X-Forwarded-Host`,
 * `X-Forwarded-Proto`, and `X-Forwarded-Port` must be strictly validated and stripped or overwritten
 * at a higher infrastructure level (e.g., at the reverse proxy or API gateway) before reaching the
 * application. Note that `Forwarded` takes precedence over `X-Forwarded-*` headers when both are
 * allowed.
 *
 * @returns A `URL` object representing the request URL.
 */
export function createRequestUrl(
  nodeRequest: IncomingMessage | Http2ServerRequest,
  trustProxyHeaders: ReadonlySet<string>,
): URL {
  const {
    headers,
    socket,
    url = '',
    originalUrl,
  } = nodeRequest as IncomingMessage & { originalUrl?: string };

  const forwardedParams = parseForwardedHeader(
    isProxyHeaderAllowed('forwarded', trustProxyHeaders) ? headers['forwarded'] : undefined,
  );

  const protocol =
    forwardedParams.proto ??
    getAllowedProxyHeaderValue(headers, 'x-forwarded-proto', trustProxyHeaders) ??
    ('encrypted' in socket && socket.encrypted ? 'https' : 'http');

  if (!VALID_PROTO_REGEX.test(protocol)) {
    throw new Error('Invalid request protocol.');
  }

  const hostname =
    forwardedParams.host ??
    getAllowedProxyHeaderValue(headers, 'x-forwarded-host', trustProxyHeaders) ??
    headers.host ??
    headers[':authority'];

  if (Array.isArray(hostname)) {
    throw new Error('host value cannot be an array.');
  }

  if (!hostname) {
    throw new Error('Invalid request origin.');
  }

  let hostnameWithPort = hostname;
  const hasPort = hostname.startsWith('[') ? hostname.includes(']:') : hostname.includes(':');
  if (!hasPort) {
    const port = getAllowedProxyHeaderValue(headers, 'x-forwarded-port', trustProxyHeaders);
    if (port !== undefined) {
      if (!VALID_PORT_REGEX.test(port)) {
        throw new Error('Header "x-forwarded-port" must be a numeric value.');
      }

      hostnameWithPort += `:${port}`;
    }
  }

  if (INVALID_HOST_CHARS_REGEX.test(hostnameWithPort)) {
    throw new Error('Invalid request origin.');
  }

  let originUrl: URL;
  try {
    originUrl = new URL(`${protocol}://${hostnameWithPort}`);
  } catch {
    throw new Error('Invalid request origin.');
  }

  if (
    (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') ||
    originUrl.pathname !== '/' ||
    originUrl.search !== '' ||
    originUrl.hash !== '' ||
    originUrl.username !== '' ||
    originUrl.password !== '' ||
    originUrl.href !== `${originUrl.origin}/`
  ) {
    throw new Error('Invalid request origin.');
  }

  const requestPath = originalUrl ?? url;
  if (requestPath && !requestPath.startsWith('/')) {
    throw new Error('Invalid request URL path.');
  }

  const requestUrl = new URL(`${originUrl.origin}${requestPath}`);
  if (
    requestUrl.origin !== originUrl.origin ||
    requestUrl.username !== '' ||
    requestUrl.password !== ''
  ) {
    throw new Error('Invalid request URL.');
  }

  return requestUrl;
}

/**
 * Gets the first value of an allowed proxy header.
 *
 * @param headers - The Node.js incoming HTTP headers.
 * @param headerName - The name of the proxy header to retrieve.
 * @param trustProxyHeaders - A set of allowed proxy headers.
 * @returns The value of the allowed proxy header, or `undefined` if not allowed or not present.
 */
function getAllowedProxyHeaderValue(
  headers: IncomingHttpHeaders,
  headerName: string,
  trustProxyHeaders: ReadonlySet<string>,
): string | undefined {
  return isProxyHeaderAllowed(headerName, trustProxyHeaders)
    ? getFirstHeaderValue(headers[headerName])
    : undefined;
}
