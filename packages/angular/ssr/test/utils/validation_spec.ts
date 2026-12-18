/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  getFirstHeaderValue,
  hasBackslashOrDotSegment,
  normalizeTrustProxyHeaders,
  sanitizeRequestHeaders,
  validateHeaders,
  validateUrl,
} from '../../src/utils/validation';

function validateRequest(
  request: Request,
  allowedHosts: ReadonlySet<string>,
  disableHostCheck: boolean,
): void {
  validateHeaders(request, allowedHosts, disableHostCheck);
  validateUrl(request.url, allowedHosts, disableHostCheck);
}

describe('Validation Utils', () => {
  describe('getFirstHeaderValue', () => {
    it('should return the first value from a comma-separated string', () => {
      expect(getFirstHeaderValue('value1, value2')).toBe('value1');
    });

    it('should return the value if it is a single string', () => {
      expect(getFirstHeaderValue('value1')).toBe('value1');
    });

    it('should return the first value from an array of strings', () => {
      expect(getFirstHeaderValue(['value1', 'value2'])).toBe('value1');
    });

    it('should return undefined for null or undefined', () => {
      expect(getFirstHeaderValue(null)).toBeUndefined();
      expect(getFirstHeaderValue(undefined)).toBeUndefined();
    });

    it('should return empty string for empty string input', () => {
      expect(getFirstHeaderValue('')).toBe('');
    });
  });

  describe('validateUrl', () => {
    const allowedHosts = new Set(['example.com', '*.google.com']);

    it('should pass for allowed hostname', () => {
      expect(() => validateUrl('http://example.com', allowedHosts)).not.toThrow();
    });

    it('should pass for wildcard allowed hostname', () => {
      expect(() => validateUrl('http://foo.google.com', allowedHosts)).not.toThrow();
    });

    it('should throw for disallowed hostname', () => {
      expect(() => validateUrl('http://evil.com', allowedHosts)).toThrowError(
        /URL with hostname "evil.com" is not allowed/,
      );
    });

    it('should match subdomains for wildcard', () => {
      expect(() => validateUrl('http://sub.foo.google.com', allowedHosts)).not.toThrow();
    });

    it('should not match base domain for wildcard (*.google.com vs google.com)', () => {
      // Logic: hostname.endsWith('.google.com') -> 'google.com'.endsWith('.google.com') is false
      expect(() => validateUrl('http://google.com', allowedHosts)).toThrowError(
        /URL with hostname "google.com" is not allowed/,
      );
    });

    it('should pass for all hostnames when "*" is used', () => {
      const allowedHosts = new Set(['*']);
      expect(() => validateUrl('http://example.com', allowedHosts)).not.toThrow();
      expect(() => validateUrl('http://google.com', allowedHosts)).not.toThrow();
      expect(() => validateUrl('http://evil.com', allowedHosts)).not.toThrow();
    });

    it('should pass for https URLs with allowed hostnames including IDNs and IPv6', () => {
      expect(() => validateUrl('https://example.com/page', allowedHosts)).not.toThrow();
      expect(() =>
        validateUrl('https://münchen.test/page', new Set(['xn--mnchen-3ya.test'])),
      ).not.toThrow();
      expect(() => validateUrl('http://[::1]:4200/page', new Set(['[::1]']))).not.toThrow();
    });

    it('should throw for non-HTTP(S) schemes, credentials, and disallowed hostname characters', () => {
      for (const { url, error } of [
        { url: 'ftp://example.com/page', error: 'URL with protocol "ftp:" is not allowed.' },
        {
          url: 'javascript://example.com/page',
          error: 'URL with protocol "javascript:" is not allowed.',
        },
        { url: 'http://user:pass@example.com/', error: 'URL must not contain credentials.' },
        {
          url: 'http://sub.google.com,.google.com/',
          error:
            'URL with hostname "sub.google.com,.google.com" contains characters that are not allowed.',
        },
        {
          url: 'http://sub.google.com%2c.google.com/',
          error:
            'URL with hostname "sub.google.com,.google.com" contains characters that are not allowed.',
        },
        {
          url: 'http://sub.google.com\uff0c.google.com/',
          error:
            'URL with hostname "sub.google.com,.google.com" contains characters that are not allowed.',
        },
        {
          url: 'http://a!b.google.com/',
          error: 'URL with hostname "a!b.google.com" contains characters that are not allowed.',
        },
      ]) {
        expect(() => validateUrl(url, new Set(['*'])))
          .withContext(`URL: "${url}"`)
          .toThrowError(error);
      }
    });

    it('should throw for a backslash, a control character or a dot segment in the host or path', () => {
      for (const url of [
        'http://example.com/public\\..\\admin',
        'http://example.com\\admin?/public',
        'http://example.com/admin//..',
        'http://example.com/public/.\t./admin',
      ]) {
        expect(() => validateUrl(url, allowedHosts))
          .withContext(url)
          .toThrowError('URL must not contain a backslash or a dot segment in its host or path.');
      }
    });

    it('should throw for a fragment or a leading or trailing space', () => {
      for (const url of [
        'http://example.com/admin#x/../public',
        'http://example.com/admin//.. ',
        ' http://example.com/admin',
      ]) {
        expect(() => validateUrl(url, allowedHosts))
          .withContext(JSON.stringify(url))
          .toThrowError('URL must not contain a backslash or a dot segment in its host or path.');
      }
    });
  });

  describe('hasBackslashOrDotSegment', () => {
    it('should return true for a backslash in the path or host', () => {
      expect(hasBackslashOrDotSegment('/public\\..\\admin')).toBeTrue();
      expect(hasBackslashOrDotSegment('\\admin')).toBeTrue();
      expect(hasBackslashOrDotSegment('http://example.com\\admin?/public')).toBeTrue();
      expect(hasBackslashOrDotSegment('/admin\\report?q=a\\b')).toBeTrue();
    });

    it('should return true for a dot segment in the path', () => {
      const urls = [
        '/admin//..',
        '/a%2fb/../admin',
        '/x/./admin',
        '/x/%2E%2e/admin',
        '/x/.%2e/admin',
        '/.',
        '../admin',
        '/public/..?q=1',
      ];

      for (const url of urls) {
        expect(hasBackslashOrDotSegment(url)).withContext(url).toBeTrue();
      }
    });

    it('should return true for an ASCII control character in the path or host', () => {
      const urls = [
        '/public/.\t./admin',
        '/public/%2\te%2e/admin',
        '/public/.\n./admin',
        '/admin\r',
        '/admin\x00',
        '/admin\x7f',
        'http://example.com\t/admin',
      ];

      for (const url of urls) {
        expect(hasBackslashOrDotSegment(url)).withContext(JSON.stringify(url)).toBeTrue();
      }
    });

    it('should return true for a fragment', () => {
      const urls = [
        '/admin#x/../public',
        '/page#top',
        '/search?q=a#top',
        'http://example.com/admin#x/../public',
      ];

      for (const url of urls) {
        expect(hasBackslashOrDotSegment(url)).withContext(url).toBeTrue();
      }
    });

    it('should return true for a leading or trailing space outside the query string', () => {
      const urls = [' ../admin', ' /admin', '/admin ', '/admin//.. ', 'http://example.com/a//.. '];

      for (const url of urls) {
        expect(hasBackslashOrDotSegment(url)).withContext(JSON.stringify(url)).toBeTrue();
      }
    });

    it('should return false for a backslash, a dot segment or a space in the query string', () => {
      expect(hasBackslashOrDotSegment('/search?q=a\\b')).toBeFalse();
      expect(hasBackslashOrDotSegment('/search?next=/a/../b')).toBeFalse();
      expect(hasBackslashOrDotSegment('/search?q=a b ')).toBeFalse();
    });

    it('should return false for dots that are not a path segment', () => {
      const urls = ['/public/admin', '/.well-known/security.txt', '/a/.../b', '/a/..b', '/a/b../c'];

      for (const url of urls) {
        expect(hasBackslashOrDotSegment(url)).withContext(url).toBeFalse();
      }
    });
  });

  describe('validateRequest', () => {
    const allowedHosts = new Set(['example.com']);

    it('should pass for valid request', () => {
      const req = new Request('http://example.com', {
        headers: {
          'x-forwarded-port': '443',
          'x-forwarded-proto': 'https',
        },
      });

      expect(() => validateRequest(req, allowedHosts, false)).not.toThrow();
    });

    it('should pass for valid request when disableHostCheck is true', () => {
      const req = new Request('http://evil.com');

      expect(() => validateRequest(req, allowedHosts, true)).not.toThrow();
    });

    it('should throw if URL hostname is invalid', () => {
      const req = new Request('http://evil.com');

      expect(() => validateRequest(req, allowedHosts, false)).toThrowError(
        /URL with hostname "evil.com" is not allowed/,
      );
    });

    it('should throw if x-forwarded-port is invalid', () => {
      const req = new Request('http://example.com', {
        headers: { 'x-forwarded-port': 'abc' },
      });

      expect(() => validateRequest(req, allowedHosts, false)).toThrowError(
        'Header "x-forwarded-port" must be a numeric value.',
      );
    });

    it('should throw if x-forwarded-proto is invalid', () => {
      const req = new Request('http://example.com', {
        headers: { 'x-forwarded-proto': 'ftp' },
      });
      expect(() => validateRequest(req, allowedHosts, false)).toThrowError(
        'Header "x-forwarded-proto" must be either "http" or "https".',
      );
    });

    it('should pass for valid x-forwarded-proto (case-insensitive)', () => {
      const req = new Request('http://example.com', {
        headers: { 'x-forwarded-proto': 'HTTP' },
      });
      expect(() => validateRequest(req, allowedHosts, false)).not.toThrow();
    });

    it('should throw if host contains path separators', () => {
      const req = new Request('http://example.com', {
        headers: { 'host': 'example.com/bad' },
      });
      expect(() => validateRequest(req, allowedHosts, false)).toThrowError(
        'Header "host" with value "example.com/bad" contains characters that are not allowed.',
      );
    });

    it('should throw if host contains invalid characters', () => {
      const req = new Request('http://example.com', {
        headers: { 'host': 'example.com?query=1' },
      });
      expect(() => validateRequest(req, allowedHosts, false)).toThrowError(
        'Header "host" with value "example.com?query=1" contains characters that are not allowed.',
      );
    });

    it('should throw if x-forwarded-host contains path separators', () => {
      const req = new Request('http://example.com', {
        headers: { 'x-forwarded-host': 'example.com/bad' },
      });
      expect(() => validateRequest(req, allowedHosts, false)).toThrowError(
        'Header "x-forwarded-host" with value "example.com/bad" contains characters that are not allowed.',
      );
    });

    it('should throw error if x-forwarded-prefix is invalid', () => {
      const inputs = [
        '//evil',
        '\\\\evil',
        '/\\evil',
        '\\/evil',
        '\\evil',
        '/./',
        '/../',
        '/foo/./bar',
        '/foo/../bar',
        '/.',
        '/..',
        './',
        '../',
        '.\\',
        '..\\',
        '/foo/.\\bar',
        '/foo/..\\bar',
        '.',
        '..',
        'https://attacker.com',
        '%2f%2f',
        '%5C',
        'http://localhost',
        'foo',
      ];

      for (const prefix of inputs) {
        const request = new Request('https://example.com', {
          headers: {
            'x-forwarded-prefix': prefix,
          },
        });

        expect(() => validateRequest(request, allowedHosts, false))
          .withContext(`Prefix: "${prefix}"`)
          .toThrowError(
            'Header "x-forwarded-prefix" is invalid. It must start with a "/" and contain ' +
              'only alphanumeric characters, hyphens, and underscores, separated by single slashes.',
          );
      }
    });

    it('should validate x-forwarded-prefix with valid usage', () => {
      const inputs = ['/foo', '/foo/baz', '/v1', '/app_name', '/', '/my-app'];

      for (const prefix of inputs) {
        const request = new Request('https://example.com', {
          headers: {
            'x-forwarded-prefix': prefix,
          },
        });

        expect(() => validateRequest(request, allowedHosts, false))
          .withContext(`Prefix: "${prefix}"`)
          .not.toThrow();
      }
    });

    it('should enforce scheme and host syntax checks even when disableHostCheck is true', () => {
      expect(() =>
        validateRequest(new Request('ftp://example.com/page'), allowedHosts, true),
      ).toThrowError('URL with protocol "ftp:" is not allowed.');
      expect(() =>
        validateRequest(
          new Request('https://example.com/page', { headers: { 'host': 'example.com/evil' } }),
          allowedHosts,
          true,
        ),
      ).toThrowError(
        'Header "host" with value "example.com/evil" contains characters that are not allowed.',
      );
    });

    it('should reject commas and disallowed characters in Host without comma-splitting', () => {
      const wildcardSubdomain = new Set(['*.good.test']);
      for (const host of [
        'sub.good.test,.good.test/injected#',
        'sub.good.test,.good.test',
        'sub.good.test%2c.good.test',
        'good.test/',
        'good.test?',
        'good.test#',
        'good.test:',
        '@good.test',
        'good.test\\bad',
        'a!b.good.test',
      ]) {
        const req = new Request('https://sub.good.test/page', { headers: { 'host': host } });
        expect(() => validateRequest(req, wildcardSubdomain, false))
          .withContext(`Host: "${host}"`)
          .toThrowError(
            `Header "host" with value "${host}" contains characters that are not allowed.`,
          );
      }

      expect(() =>
        validateRequest(
          new Request('http://example.com', { headers: { 'host': 'example.com, evil.com' } }),
          allowedHosts,
          false,
        ),
      ).toThrowError('Header "host" contains an invalid value and cannot be parsed.');
    });

    it('should reject empty host, x-forwarded-host, and x-forwarded-proto values', () => {
      const cases: Array<{ headers: Record<string, string>; error: string }> = [
        {
          headers: { 'host': '' },
          error: 'Header "host" contains an invalid value and cannot be parsed.',
        },
        {
          headers: { 'x-forwarded-host': '' },
          error: 'Header "x-forwarded-host" contains an invalid value and cannot be parsed.',
        },
        {
          headers: { 'x-forwarded-host': ', foo' },
          error: 'Header "x-forwarded-host" contains an invalid value and cannot be parsed.',
        },
        {
          headers: { 'x-forwarded-proto': '' },
          error: 'Header "x-forwarded-proto" must be either "http" or "https".',
        },
        {
          headers: { 'x-forwarded-proto': ', https' },
          error: 'Header "x-forwarded-proto" must be either "http" or "https".',
        },
      ];

      for (const { headers, error } of cases) {
        const req = new Request('http://example.com', { headers });
        expect(() => validateRequest(req, allowedHosts, false))
          .withContext(JSON.stringify(headers))
          .toThrowError(error);
      }
    });

    it('should allow empty optional x-forwarded-port and x-forwarded-prefix headers', () => {
      const req = new Request('http://example.com', {
        headers: {
          'x-forwarded-port': '',
          'x-forwarded-prefix': '',
        },
      });
      expect(() => validateRequest(req, allowedHosts, false)).not.toThrow();
    });
  });

  describe('sanitizeRequestHeaders', () => {
    it('should allow x-forwarded-host and x-forwarded-proto when undefined', () => {
      const req = new Request('http://example.com', {
        headers: {
          'host': 'example.com',
          'x-forwarded-host': 'proxy.com',
          'x-forwarded-proto': 'https',
        },
      });
      const { request: secured } = sanitizeRequestHeaders(
        req,
        normalizeTrustProxyHeaders(undefined),
      );

      expect(secured.headers.get('host')).toBe('example.com');
      expect(secured.headers.get('x-forwarded-host')).toBe('proxy.com');
      expect(secured.headers.get('x-forwarded-proto')).toBe('https');
    });

    it('should set deoptToCSR when x-forwarded-prefix is present and undefined', () => {
      const req = new Request('http://example.com', {
        headers: {
          'x-forwarded-prefix': '/prefix',
        },
      });
      const { deoptToCSR } = sanitizeRequestHeaders(req, normalizeTrustProxyHeaders(undefined));

      expect(deoptToCSR).toBeTrue();
    });

    it('should retain allowed proxy headers when explicitly provided', () => {
      const trustProxyHeaders = new Set(['x-forwarded-host']);
      const req = new Request('http://example.com', {
        headers: {
          'host': 'example.com',
          'x-forwarded-host': 'proxy.com',
          'x-forwarded-proto': 'https',
        },
      });
      const { request: secured } = sanitizeRequestHeaders(req, trustProxyHeaders);

      expect(secured.headers.get('host')).toBe('example.com');
      expect(secured.headers.get('x-forwarded-host')).toBe('proxy.com');
      expect(secured.headers.has('x-forwarded-proto')).toBeFalse();
    });

    it('should retain all proxy headers when trustProxyHeaders is true', () => {
      const req = new Request('http://example.com', {
        headers: {
          'host': 'example.com',
          'x-forwarded-host': 'proxy.com',
          'x-forwarded-proto': 'https',
        },
      });
      const { request: secured } = sanitizeRequestHeaders(req, normalizeTrustProxyHeaders(true));

      expect(secured.headers.get('host')).toBe('example.com');
      expect(secured.headers.get('x-forwarded-host')).toBe('proxy.com');
      expect(secured.headers.get('x-forwarded-proto')).toBe('https');
    });

    it('should not clone the request if no proxy headers need to be removed', () => {
      const req = new Request('http://example.com', {
        headers: { 'accept': 'application/json' },
      });
      const { request: secured } = sanitizeRequestHeaders(
        req,
        normalizeTrustProxyHeaders(undefined),
      );

      expect(secured).toBe(req);
      expect(secured.headers.get('accept')).toBe('application/json');
    });

    it('should transfer request body without teeing when removing unallowed headers', async () => {
      const req = new Request('http://example.com', {
        method: 'POST',
        body: 'test body',
        headers: {
          'host': 'example.com',
          'x-forwarded-for': '203.0.113.7',
        },
      });

      const { request: secured } = sanitizeRequestHeaders(
        req,
        normalizeTrustProxyHeaders(undefined),
      );

      // The new request takes over the same body stream. `request.clone()` would tee it, and
      // `new Request(req, ...)` without a body would pipe it into a new stream.
      expect(secured).not.toBe(req);
      expect(secured.body).toBe(req.body);
      expect(await secured.text()).toBe('test body');
    });

    it('should not start reading the body when removing unallowed headers', async () => {
      let pulls = 0;
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            pulls++;
            controller.enqueue(new TextEncoder().encode('payload'));
            controller.close();
          },
        },
        { highWaterMark: 0 },
      );
      const req = new Request('http://example.com', {
        method: 'POST',
        headers: {
          'host': 'example.com',
          'x-forwarded-for': '203.0.113.7',
        },
        body,
        duplex: 'half',
      } as RequestInit);

      const { request: secured } = sanitizeRequestHeaders(
        req,
        normalizeTrustProxyHeaders(undefined),
      );
      await new Promise((resolve) => setTimeout(resolve));

      expect(secured).not.toBe(req);
      expect(pulls).toBe(0);
      expect(await secured.text()).toBe('payload');
    });
  });
});
