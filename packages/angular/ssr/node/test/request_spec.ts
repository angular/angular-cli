/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { normalizeTrustProxyHeaders } from '../../src/utils/validation';
import { createRequestUrl } from '../src/request';

// Helper to create a mock request object for testing.
function createRequest(details: {
  headers: Record<string, string | string[] | undefined>;
  encryptedSocket?: boolean;
  url?: string;
  originalUrl?: string;
}): IncomingMessage {
  return {
    headers: details.headers,
    socket: details.encryptedSocket ? ({ encrypted: true } as unknown as Socket) : new Socket(),
    url: details.url,
    originalUrl: details.originalUrl,
  } as unknown as IncomingMessage;
}

describe('createRequestUrl', () => {
  it('should create a http URL with hostname and port from the host header', () => {
    const url = createRequestUrl(
      createRequest({
        headers: { host: 'localhost:8080' },
        url: '/test',
      }),
      new Set(),
    );
    expect(url.href).toBe('http://localhost:8080/test');
  });

  it('should create a https URL when the socket is encrypted', () => {
    const url = createRequestUrl(
      createRequest({
        headers: { host: 'example.com' },
        encryptedSocket: true,
        url: '/test',
      }),
      new Set(),
    );
    expect(url.href).toBe('https://example.com/test');
  });

  it('should use "/" as the path when the URL path is empty', () => {
    const url = createRequestUrl(
      createRequest({
        headers: { host: 'example.com' },
        encryptedSocket: true,
        url: '',
      }),
      new Set(),
    );
    expect(url.href).toBe('https://example.com/');
  });

  it('should preserve query parameters in the URL path', () => {
    const url = createRequestUrl(
      createRequest({
        headers: { host: 'example.com' },
        encryptedSocket: true,
        url: '/test?a=1',
      }),
      new Set(),
    );
    expect(url.href).toBe('https://example.com/test?a=1');
  });

  it('should preserve a backslash in the query string', () => {
    const url = createRequestUrl(
      createRequest({
        headers: { host: 'example.com' },
        url: '/search?q=a\\b',
      }),
      new Set(),
    );
    expect(url.href).toBe('http://example.com/search?q=a\\b');
  });

  it('should prioritize "originalUrl" over "url" for the path', () => {
    const url = createRequestUrl(
      createRequest({
        headers: { host: 'example.com' },
        encryptedSocket: true,
        url: '/test',
        originalUrl: '/original',
      }),
      new Set(),
    );
    expect(url.href).toBe('https://example.com/original');
  });

  it('should use "/" as the path when both "url" and "originalUrl" are not provided', () => {
    const url = createRequestUrl(
      createRequest({
        headers: { host: 'example.com' },
        encryptedSocket: true,
        url: undefined,
        originalUrl: undefined,
      }),
      new Set(),
    );
    expect(url.href).toBe('https://example.com/');
  });

  it('should treat a protocol-relative value in "url" as part of the path', () => {
    const url = createRequestUrl(
      createRequest({
        headers: { host: 'localhost:8080' },
        url: '//example.com/test',
      }),
      new Set(),
    );
    expect(url.href).toBe('http://localhost:8080//example.com/test');
  });

  it('should treat a protocol-relative value in "originalUrl" as part of the path', () => {
    const url = createRequestUrl(
      createRequest({
        headers: { host: 'localhost:8080' },
        url: '/test',
        originalUrl: '//example.com/original',
      }),
      new Set(),
    );
    expect(url.href).toBe('http://localhost:8080//example.com/original');
  });

  it('should prioritize "x-forwarded-host" and "x-forwarded-proto" headers', () => {
    const url = createRequestUrl(
      createRequest({
        headers: {
          host: 'localhost:8080',
          'x-forwarded-host': 'example.com',
          'x-forwarded-proto': 'https',
        },
        url: '/test',
      }),
      normalizeTrustProxyHeaders(true),
    );
    expect(url.href).toBe('https://example.com/test');
  });

  it('should use "x-forwarded-port" header for the port', () => {
    const url = createRequestUrl(
      createRequest({
        headers: {
          host: 'localhost:8080',
          'x-forwarded-host': 'example.com',
          'x-forwarded-proto': 'https',
          'x-forwarded-port': '8443',
        },
        url: '/test',
      }),
      normalizeTrustProxyHeaders(true),
    );
    expect(url.href).toBe('https://example.com:8443/test');
  });

  it('should reject empty, missing, or invalid host, protocol, port, and path values', () => {
    const cases: Array<{
      headers: Record<string, string | undefined>;
      url?: string;
      error?: string;
    }> = [
      { headers: { host: 'localhost:8080', 'x-forwarded-host': '' }, url: '/good.test/admin' },
      { headers: { host: 'localhost:8080', 'x-forwarded-host': ',foo' }, url: '/good.test/admin' },
      { headers: { host: '' }, url: '/good.test/admin' },
      { headers: { host: '', ':authority': 'example.com:8443' }, url: '/good.test/admin' },
      { headers: {}, url: '/good.test/admin' },
      { headers: { host: 'sub.good.test,.good.test/injected#' } },
      { headers: { host: 'sub.good.test,.good.test' } },
      { headers: { host: 'sub.good.test%2c.good.test' } },
      { headers: { host: 'user:pass@good.test' } },
      { headers: { host: '@good.test' } },
      { headers: { host: 'good.test/' } },
      { headers: { host: 'good.test?' } },
      { headers: { host: 'good.test#' } },
      { headers: { host: 'good.test:' } },
      { headers: { host: 'good.test\x00' } },
      { headers: { host: 'a!b.good.test' } },
      { headers: { host: 'localhost:8080', 'x-forwarded-host': 'user:pass@good.test' } },
      { headers: { host: 'example.com', 'x-forwarded-proto': '' } },
      { headers: { host: 'example.com', 'x-forwarded-proto': 'ftp' } },
      { headers: { host: 'example.com', 'x-forwarded-proto': 'javascript' } },
      {
        headers: { host: 'example.com', 'x-forwarded-port': '8443/evil#' },
        error: 'Header "x-forwarded-port" must be a numeric value.',
      },
      {
        headers: { host: 'good.test' },
        url: '@evil.test/test',
        error: 'Invalid request URL path.',
      },
      { headers: { host: 'good.test' }, url: ':80/test', error: 'Invalid request URL path.' },
      {
        headers: { host: 'good.test' },
        url: '/public\\..\\admin',
        error: 'Invalid request URL path.',
      },
      { headers: { host: 'good.test' }, url: '/admin\\report', error: 'Invalid request URL path.' },
      { headers: { host: 'good.test' }, url: '/admin//..', error: 'Invalid request URL path.' },
      {
        headers: { host: 'good.test' },
        url: '/a%2fb/../admin',
        error: 'Invalid request URL path.',
      },
      {
        headers: { host: 'good.test' },
        url: '/admin#x/../public',
        error: 'Invalid request URL path.',
      },
      { headers: { host: 'good.test' }, url: '/page?q=1#top', error: 'Invalid request URL path.' },
      { headers: { host: 'good.test' }, url: '/admin//.. ', error: 'Invalid request URL path.' },
    ];

    for (const { headers, url = '/test', error } of cases) {
      const expectation = expect(() =>
        createRequestUrl(createRequest({ headers, url }), normalizeTrustProxyHeaders(true)),
      ).withContext(`${JSON.stringify(headers)} ${url}`);
      if (error) {
        expectation.toThrowError(error);
      } else {
        expectation.toThrowError();
      }
    }
  });

  it('should support ":authority", empty "x-forwarded-port", uppercase proto, and IPv6 ports', () => {
    for (const { headers, expected } of [
      { headers: { ':authority': 'example.com:8443' }, expected: 'http://example.com:8443/test' },
      {
        headers: { host: 'example.com', 'x-forwarded-proto': 'HTTPS', 'x-forwarded-port': '' },
        expected: 'https://example.com/test',
      },
      { headers: { host: '[::1]:4200' }, expected: 'http://[::1]:4200/test' },
      {
        headers: { host: '[::1]', 'x-forwarded-port': '4200' },
        expected: 'http://[::1]:4200/test',
      },
      {
        headers: { host: '[::1]:4200', 'x-forwarded-port': '8080' },
        expected: 'http://[::1]:4200/test',
      },
    ]) {
      const url = createRequestUrl(
        createRequest({ headers, url: '/test' }),
        normalizeTrustProxyHeaders(true),
      );
      expect(url.href).toBe(expected);
    }
  });
});
