/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { normalizeTrustProxyHeaders } from '../../src/utils/headers';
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

  it('should prioritize "forwarded" header over standard and x-forwarded headers', () => {
    const url = createRequestUrl(
      createRequest({
        headers: {
          host: 'localhost:8080',
          'x-forwarded-host': 'other.com',
          'x-forwarded-proto': 'http',
          'forwarded': 'host=example.com;proto=https',
        },
        url: '/test',
      }),
      normalizeTrustProxyHeaders(true),
    );
    expect(url.href).toBe('https://example.com/test');
  });

  it('should parse forwarded parameters correctly (including quoted values)', () => {
    const url = createRequestUrl(
      createRequest({
        headers: {
          host: 'localhost:8080',
          'forwarded': 'host="example.com:8443";proto="https"',
        },
        url: '/test',
      }),
      normalizeTrustProxyHeaders(true),
    );
    expect(url.href).toBe('https://example.com:8443/test');
  });

  it('should not treat parameters inside quoted values as top-level parameters in "forwarded" header', () => {
    const url = createRequestUrl(
      createRequest({
        headers: {
          host: 'localhost:8080',
          'forwarded': 'for="192.0.2.60;host=evil.com";proto=https',
        },
        url: '/test',
      }),
      normalizeTrustProxyHeaders(true),
    );
    expect(url.href).toBe('https://localhost:8080/test');
  });

  it('should ignore "forwarded" header when it is not trusted', () => {
    const url = createRequestUrl(
      createRequest({
        headers: {
          host: 'localhost:8080',
          'forwarded': 'host=example.com;proto=https',
        },
        url: '/test',
      }),
      normalizeTrustProxyHeaders(false),
    );
    expect(url.href).toBe('http://localhost:8080/test');
  });

  it('should preserve quoted commas in "forwarded" header without truncating subsequent parameters', () => {
    const url = createRequestUrl(
      createRequest({
        headers: {
          host: 'localhost:8080',
          'forwarded': 'by="a,b";host=good.com;proto=https',
        },
        url: '/test',
      }),
      normalizeTrustProxyHeaders(true),
    );
    expect(url.href).toBe('https://good.com/test');
  });

  it('should handle array-valued "forwarded" headers matching Fetch Headers joining', () => {
    const url = createRequestUrl(
      createRequest({
        headers: {
          host: 'localhost:8080',
          'forwarded': ['by="a,b";host=good.com;proto=https', 'host=internal.local;proto=http'],
        },
        url: '/test',
      }),
      normalizeTrustProxyHeaders(true),
    );
    expect(url.href).toBe('https://good.com/test');
  });

  it('should reject quoted-comma "forwarded" parser-differential payloads', () => {
    const payloads = [
      'proto=https://good.com/injected#;a="b,";proto=https',
      'host=good.com/injected#;a="b,";host=good.com',
      'host=good.com?smuggled=1#;a="b,";host=good.com',
      ['proto=https://good.com/injected#;a="b,"', 'host=good.com;proto=https'],
      ['host=good.com/injected#;a="b,"', 'host=good.com;proto=https'],
      ['host=good.com?smuggled=1#;a="b,"', 'host=good.com;proto=https'],
    ];

    for (const forwarded of payloads) {
      expect(() =>
        createRequestUrl(
          createRequest({
            headers: {
              host: 'localhost:8080',
              forwarded,
            },
            url: '/secret',
          }),
          normalizeTrustProxyHeaders(true),
        ),
      )
        .withContext(`Forwarded: ${JSON.stringify(forwarded)}`)
        .toThrowError();
    }
  });

  it('should reject quoted path, query, or scheme smuggling in "forwarded" parameters', () => {
    expect(() =>
      createRequestUrl(
        createRequest({
          headers: {
            host: 'localhost:8080',
            'forwarded': 'proto="https://good.com/injected#";a="b,"',
          },
          url: '/secret',
        }),
        normalizeTrustProxyHeaders(true),
      ),
    ).toThrowError('Invalid request protocol.');

    for (const host of ['good.com/injected#', 'good.com?smuggled=1#']) {
      expect(() =>
        createRequestUrl(
          createRequest({
            headers: {
              host: 'localhost:8080',
              'forwarded': `host="${host}";a="b,"`,
            },
            url: '/secret',
          }),
          normalizeTrustProxyHeaders(true),
        ),
      )
        .withContext(`Forwarded host: ${host}`)
        .toThrowError('Invalid request origin.');
    }
  });

  it('should reject empty host headers instead of treating the request path as hostname', () => {
    const cases: Array<{ name: string; headers: Record<string, string | undefined> }> = [
      {
        name: 'empty x-forwarded-host',
        headers: { host: 'localhost:8080', 'x-forwarded-host': '' },
      },
      {
        name: 'leading-comma x-forwarded-host',
        headers: { host: 'localhost:8080', 'x-forwarded-host': ',foo' },
      },
      {
        name: 'empty forwarded host parameter',
        headers: { host: 'localhost:8080', 'forwarded': 'host=' },
      },
      {
        name: 'empty quoted forwarded host parameter',
        headers: { host: 'localhost:8080', 'forwarded': 'host=""' },
      },
      {
        name: 'empty host header',
        headers: { host: '' },
      },
      {
        name: 'missing host and :authority headers',
        headers: {},
      },
    ];

    for (const { name, headers } of cases) {
      expect(() =>
        createRequestUrl(
          createRequest({
            headers,
            url: '/good.com/admin',
          }),
          normalizeTrustProxyHeaders(true),
        ),
      )
        .withContext(name)
        .toThrowError();
    }
  });

  it('should fall back to ":authority" when "host" is absent, but reject empty "host"', () => {
    const url = createRequestUrl(
      createRequest({
        headers: { ':authority': 'example.com:8443' },
        url: '/test',
      }),
      new Set(),
    );
    expect(url.href).toBe('http://example.com:8443/test');

    expect(() =>
      createRequestUrl(
        createRequest({
          headers: { host: '', ':authority': 'example.com:8443' },
          url: '/good.com/admin',
        }),
        new Set(),
      ),
    ).toThrowError('Invalid request origin.');
  });

  it('should reject commas in the "host" header', () => {
    for (const host of ['sub.good.com,.good.com/injected#', 'sub.good.com,.good.com']) {
      expect(() =>
        createRequestUrl(
          createRequest({
            headers: { host },
            url: '/test',
          }),
          new Set(),
        ),
      )
        .withContext(`Host: ${host}`)
        .toThrowError('Invalid request origin.');
    }
  });

  it('should reject empty and non-HTTP schemes in protocol headers', () => {
    const cases: Array<Record<string, string>> = [
      { host: 'example.com', 'x-forwarded-proto': '' },
      { host: 'example.com', 'x-forwarded-proto': ',https' },
      { host: 'example.com', 'x-forwarded-proto': 'ftp' },
      { host: 'example.com', 'x-forwarded-proto': 'javascript' },
      { host: 'example.com', 'forwarded': 'proto=' },
      { host: 'example.com', 'forwarded': 'proto=""' },
      { host: 'example.com', 'forwarded': 'proto=ftp' },
      { host: 'example.com', 'forwarded': 'proto=javascript' },
    ];

    for (const headers of cases) {
      expect(() =>
        createRequestUrl(
          createRequest({
            headers,
            url: '/test',
          }),
          normalizeTrustProxyHeaders(true),
        ),
      )
        .withContext(JSON.stringify(headers))
        .toThrowError();
    }
  });

  it('should accept case-insensitive HTTP/HTTPS schemes in protocol headers', () => {
    const url = createRequestUrl(
      createRequest({
        headers: {
          host: 'example.com',
          'x-forwarded-proto': 'HTTPS',
        },
        url: '/test',
      }),
      normalizeTrustProxyHeaders(true),
    );
    expect(url.href).toBe('https://example.com/test');
  });

  it('should reject userinfo and structural URL delimiters in host headers', () => {
    const badHosts = [
      'user:pass@good.com',
      '@good.com',
      'good.com#',
      'good.com?',
      'good.com/',
      'good.com\\',
    ];

    for (const badHost of badHosts) {
      expect(() =>
        createRequestUrl(
          createRequest({
            headers: { host: badHost },
            url: '/test',
          }),
          new Set(),
        ),
      )
        .withContext(`host=${badHost}`)
        .toThrowError('Invalid request origin.');

      expect(() =>
        createRequestUrl(
          createRequest({
            headers: { host: 'localhost:8080', 'x-forwarded-host': badHost },
            url: '/test',
          }),
          normalizeTrustProxyHeaders(true),
        ),
      )
        .withContext(`x-forwarded-host=${badHost}`)
        .toThrowError('Invalid request origin.');
    }

    expect(() =>
      createRequestUrl(
        createRequest({
          headers: { host: 'localhost:8080', 'forwarded': 'host="user:pass@good.com";proto=https' },
          url: '/test',
        }),
        normalizeTrustProxyHeaders(true),
      ),
    ).toThrowError('Invalid request origin.');
  });

  it('should reject invalid "x-forwarded-port" values', () => {
    for (const port of ['abc', '8443/evil#']) {
      expect(() =>
        createRequestUrl(
          createRequest({
            headers: {
              host: 'example.com',
              'x-forwarded-port': port,
            },
            url: '/test',
          }),
          normalizeTrustProxyHeaders(true),
        ),
      )
        .withContext(`x-forwarded-port=${port}`)
        .toThrowError('Header "x-forwarded-port" must be a numeric value.');
    }
  });

  it('should reject non-slash request URL paths that could alter the origin', () => {
    for (const url of ['@evil.com/test', '.evil.com/test', ':80/test']) {
      expect(() =>
        createRequestUrl(
          createRequest({
            headers: { host: 'good.com' },
            url,
          }),
          new Set(),
        ),
      )
        .withContext(`url=${url}`)
        .toThrowError('Invalid request URL path.');
    }
  });

  it('should preserve protocol-relative paths with trusted proxy headers', () => {
    const url = createRequestUrl(
      createRequest({
        headers: {
          host: 'localhost:8080',
          'forwarded': 'host=good.com;proto=https',
        },
        url: '//evil.com/test',
      }),
      normalizeTrustProxyHeaders(true),
    );
    expect(url.hostname).toBe('good.com');
    expect(url.pathname).toBe('//evil.com/test');
    expect(url.href).toBe('https://good.com//evil.com/test');
  });

  it('should support IPv6 host literals with and without ports', () => {
    expect(
      createRequestUrl(
        createRequest({
          headers: { host: '[::1]:4200' },
          url: '/test',
        }),
        new Set(),
      ).href,
    ).toBe('http://[::1]:4200/test');

    expect(
      createRequestUrl(
        createRequest({
          headers: { host: '[::1]', 'x-forwarded-port': '4200' },
          url: '/test',
        }),
        normalizeTrustProxyHeaders(true),
      ).href,
    ).toBe('http://[::1]:4200/test');

    expect(
      createRequestUrl(
        createRequest({
          headers: { host: '[::1]:4200', 'x-forwarded-port': '8080' },
          url: '/test',
        }),
        normalizeTrustProxyHeaders(true),
      ).href,
    ).toBe('http://[::1]:4200/test');

    expect(
      createRequestUrl(
        createRequest({
          headers: { host: 'localhost:8080', 'forwarded': 'host="[::1]:4200";proto=https' },
          url: '/test',
        }),
        normalizeTrustProxyHeaders(true),
      ).href,
    ).toBe('https://[::1]:4200/test');
  });
});
