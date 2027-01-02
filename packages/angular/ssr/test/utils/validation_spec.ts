/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

// The compiler is needed as tests are in JIT.
/* eslint-disable import/no-unassigned-import */
import '@angular/compiler';
/* eslint-enable import/no-unassigned-import */

import {
  getFirstHeaderValue,
  normalizeTrustProxyHeaders,
  parseForwardedHeader,
} from '../../src/utils/headers';
import {
  hasBackslashOrDotSegment,
  sanitizeRequestHeaders,
  validateHeaders,
  validateUrl,
} from '../../src/utils/validation';

function validateRequest(
  request: Request,
  allowedHosts: ReadonlySet<string>,
  disableHostCheck: boolean,
): void {
  const url = validateUrl(request.url, allowedHosts, disableHostCheck);
  validateHeaders(request, url, allowedHosts, disableHostCheck);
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

  describe('parseForwardedHeader', () => {
    it('should return an empty object for null, undefined, or empty string', () => {
      expect(parseForwardedHeader(null)).toEqual({});
      expect(parseForwardedHeader(undefined)).toEqual({});
      expect(parseForwardedHeader('')).toEqual({});
    });

    it('should parse simple parameters correctly', () => {
      expect(parseForwardedHeader('host=example.com;proto=https')).toEqual({
        host: 'example.com',
        proto: 'https',
      });
    });

    it('should handle case-insensitivity of parameter names', () => {
      expect(parseForwardedHeader('Host=example.com;PROTO=https')).toEqual({
        host: 'example.com',
        proto: 'https',
      });
    });

    it('should handle whitespace around separators', () => {
      expect(parseForwardedHeader('  host  =  example.com  ;  proto  =  https  ')).toEqual({
        host: 'example.com',
        proto: 'https',
      });
    });

    it('should parse quoted strings correctly and remove outer quotes', () => {
      expect(parseForwardedHeader('host="example.com";proto="https"')).toEqual({
        host: 'example.com',
        proto: 'https',
      });
    });

    it('should handle escaped characters inside quoted strings', () => {
      expect(parseForwardedHeader('host="example.com\\"escaped\\"";proto=https')).toEqual({
        host: 'example.com"escaped"',
        proto: 'https',
      });
    });

    it('should handle semicolons inside quoted strings correctly', () => {
      expect(parseForwardedHeader('host="example.com;with;semicolons";proto=https')).toEqual({
        host: 'example.com;with;semicolons',
        proto: 'https',
      });
    });

    it('should handle commas inside quoted strings correctly without splitting the element', () => {
      expect(parseForwardedHeader('host="example.com,with,commas";proto=https')).toEqual({
        host: 'example.com,with,commas',
        proto: 'https',
      });
    });

    it('should only parse the first (leftmost) element in a comma-separated list', () => {
      expect(
        parseForwardedHeader('host=example.com;proto=https, for=192.0.2.60;proto=http'),
      ).toEqual({
        host: 'example.com',
        proto: 'https',
      });
    });

    it('should ignore parameters without values (no equals sign)', () => {
      expect(parseForwardedHeader('host; proto=https')).toEqual({
        proto: 'https',
      });
    });

    it('should handle empty parameter values', () => {
      expect(parseForwardedHeader('host=; proto=https')).toEqual({
        host: '',
        proto: 'https',
      });
    });

    it('should throw when parameter names or values are malformed', () => {
      for (const header of [
        'host=example.com extra; proto=https',
        'ho st=value; proto=https',
        '"a,b"=c; proto=https',
        'host="example.com;proto=https',
        'proto="https\\',
        'proto="https"extra',
        'proto=https://good.test/injected#;a="b,";proto=https',
        'host=good.test/injected#;a="b,";host=good.test',
        ['proto=https://good.test/injected#;a="b', 'for="1.2.3.4";proto=https;host=good.test'],
      ]) {
        expect(() => parseForwardedHeader(header))
          .withContext(`Forwarded: ${JSON.stringify(header)}`)
          .toThrowError(/Malformed "Forwarded" header/);
      }
    });

    it('should support string[] inputs, null-prototype maps, extension "=" values, and duplicate non-host/proto keys', () => {
      const parsed = parseForwardedHeader([
        'for=1.2.3.4;for=5.6.7.8;sig=YWJjZA==;__proto__=x;host=example.com;proto=https',
        'host=internal.local;proto=http',
      ]);

      expect(Object.getPrototypeOf(parsed)).toBeNull();
      expect(parsed).toEqual({
        for: '1.2.3.4',
        sig: 'YWJjZA==',
        ['__proto__']: 'x',
        host: 'example.com',
        proto: 'https',
      });
    });
  });

  describe('normalizeTrustProxyHeaders', () => {
    it('should return an empty set when input is undefined', () => {
      expect(normalizeTrustProxyHeaders(undefined)).toEqual(new Set());
    });

    it('should return an empty set when input is false', () => {
      expect(normalizeTrustProxyHeaders(false)).toEqual(new Set());
    });

    it('should return a set containing "*" when input is true', () => {
      expect(normalizeTrustProxyHeaders(true)).toEqual(new Set(['*']));
    });

    it('should return a set of lowercased header names when input is an array of strings', () => {
      expect(normalizeTrustProxyHeaders(['X-Forwarded-Host', 'X-Forwarded-Proto'])).toEqual(
        new Set(['x-forwarded-host', 'x-forwarded-proto']),
      );
    });

    it('should return a set containing "forwarded" when input is an array containing it', () => {
      expect(normalizeTrustProxyHeaders(['Forwarded'])).toEqual(new Set(['forwarded']));
    });

    it('should throw an error if input array contains "*"', () => {
      expect(() => normalizeTrustProxyHeaders(['*'])).toThrowError(
        '"*" is not allowed as a value for the "trustProxyHeaders" option.',
      );
      expect(() => normalizeTrustProxyHeaders(['X-Forwarded-Host', '*'])).toThrowError(
        '"*" is not allowed as a value for the "trustProxyHeaders" option.',
      );
    });

    it('should throw an error if input array contains an invalid proxy header name', () => {
      expect(() => normalizeTrustProxyHeaders(['invalid-header'])).toThrowError(
        '"invalid-header" is not a valid proxy header. Trusted proxy headers must be "forwarded" or start with "x-forwarded-".',
      );
      expect(() => normalizeTrustProxyHeaders(['x-forward-host'])).toThrowError(
        '"x-forward-host" is not a valid proxy header. Trusted proxy headers must be "forwarded" or start with "x-forwarded-".',
      );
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
        'http://example.com/admin%2f..%2fpublic',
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

    it('should pass for any port when the allowed host has no port', () => {
      expect(() => validateUrl('http://example.com:8080', allowedHosts)).not.toThrow();
    });

    it('should validate the port of the URL', () => {
      const allowedHosts = new Set(['example.com:8080']);
      expect(() => validateUrl('http://example.com:8080', allowedHosts)).not.toThrow();
      expect(() => validateUrl('http://example.com:4000', allowedHosts)).toThrowError(
        /URL with hostname "example.com" is not allowed/,
      );
    });

    it('should use the default port of the protocol when the URL has no port', () => {
      expect(() => validateUrl('https://example.com', new Set(['example.com:443']))).not.toThrow();
      expect(() => validateUrl('http://example.com', new Set(['example.com:80']))).not.toThrow();
      expect(() => validateUrl('http://example.com', new Set(['example.com:443']))).toThrowError(
        /URL with hostname "example.com" is not allowed/,
      );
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

    it('should return true for a dot segment next to an encoded separator or a semicolon', () => {
      const urls = [
        '/admin%2f..%2fpublic',
        '/admin%2F%2e%2E/public',
        '/admin/.%2fpublic',
        '/admin%5c..%5cpublic',
        '/admin/..;a=1/public',
        '/search;q=a%2f..%2fb',
        'http://example.com/admin%2f..%2fpublic',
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
      const urls = [
        '/public/admin',
        '/.well-known/security.txt',
        '/a/.../b',
        '/a/..b',
        '/a/b../c',
        '/files/docs%2F2026%2Freport.pdf',
        '/files/src%2F.gitignore',
        '/search;q=.',
      ];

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

    it('should pass for valid request with forwarded header', () => {
      const req = new Request('http://example.com', {
        headers: {
          'forwarded': 'host=example.com;proto=https',
        },
      });

      expect(() => validateRequest(req, allowedHosts, false)).not.toThrow();
    });

    it('should throw if forwarded host contains path separators', () => {
      const req = new Request('http://example.com', {
        headers: {
          'forwarded': 'host="example.com/bad"',
        },
      });
      expect(() => validateRequest(req, allowedHosts, false)).toThrowError(
        'Header "Forwarded "host"" with value "example.com/bad" contains characters that are not allowed.',
      );
    });

    it('should throw if forwarded host is not allowed', () => {
      const req = new Request('http://example.com', {
        headers: {
          'forwarded': 'host=evil.com',
        },
      });
      expect(() => validateRequest(req, allowedHosts, false)).toThrowError(
        'Header "Forwarded "host"" with value "evil.com" is not allowed.',
      );
    });

    it('should throw if forwarded proto is invalid', () => {
      const req = new Request('http://example.com', {
        headers: {
          'forwarded': 'proto=ftp',
        },
      });
      expect(() => validateRequest(req, allowedHosts, false)).toThrowError(
        'Header "forwarded" proto parameter must be either "http" or "https".',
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

    it('should reject empty host, x-forwarded-host, x-forwarded-proto, and forwarded host/proto values', () => {
      const cases: Array<{ headers: Record<string, string>; error: RegExp | string }> = [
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
          headers: { 'forwarded': 'host=;proto=https' },
          error: 'Header "Forwarded "host"" contains an invalid value and cannot be parsed.',
        },
        {
          headers: { 'forwarded': 'host=""' },
          error: 'Header "Forwarded "host"" contains an invalid value and cannot be parsed.',
        },
        {
          headers: { 'forwarded': 'host=example.com;proto=' },
          error: 'Header "forwarded" proto parameter must be either "http" or "https".',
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

    it('should reject quoted-comma forwarded bypasses and accept valid RFC 7239 headers', () => {
      const goodHosts = new Set(['good.test']);
      for (const forwarded of [
        'proto=https://good.test/injected#;a="b,";proto=https',
        'host=good.test/injected#;a="b,";host=good.test',
        'proto="https://good.test/injected#,x";proto=https',
        'proto=https;proto=',
        'host=good.test;host=',
      ]) {
        const req = new Request('https://good.test/page', { headers: { 'forwarded': forwarded } });
        expect(() => validateRequest(req, goodHosts, false))
          .withContext(`Forwarded: "${forwarded}"`)
          .toThrowError(/Malformed "Forwarded" header/);
      }

      for (const forwarded of [
        'by="a,b";host=good.test;proto=https',
        'host=good.test;proto=https, for=192.0.2.60;host=evil.test;proto=http',
        'for="[2001:db8:cafe::17]:4711";host="good.test:8443";proto=https',
      ]) {
        const req = new Request('https://good.test/page', { headers: { 'forwarded': forwarded } });
        expect(() => validateRequest(req, goodHosts, false))
          .withContext(`Forwarded: "${forwarded}"`)
          .not.toThrow();
      }
    });

    it('should pass when the host header carries an allowed port', () => {
      const request = new Request('https://example.com:8443', {
        headers: { 'host': 'example.com:8443' },
      });

      expect(() => validateRequest(request, new Set(['example.com:8443']), false)).not.toThrow();
    });

    it('should throw when the host header carries a port that is not allowed', () => {
      for (const host of ['example.com:4000', 'example.com:80']) {
        const request = new Request('https://example.com', { headers: { host } });

        expect(() => validateRequest(request, new Set(['example.com:443']), false))
          .withContext(`Host: "${host}"`)
          .toThrowError(`Header "host" with value "${host}" is not allowed.`);
      }
    });

    it('should use the port of the request URL when the host header has no port', () => {
      for (const host of ['example.com', 'Example.com']) {
        const request = new Request('https://example.com:8443', { headers: { host } });

        expect(() => validateRequest(request, new Set(['example.com:8443']), false))
          .withContext(`Host: "${host}"`)
          .not.toThrow();
      }
    });

    it('should validate an explicit default port in the host header', () => {
      for (const { url, host, port } of [
        { url: 'https://example.com:8443', host: 'example.com:443', port: '443' },
        { url: 'https://example.com:8443', host: 'example.com:0443', port: '443' },
        { url: 'http://example.com:8080', host: 'example.com:80', port: '80' },
        { url: 'http://example.com:8080', host: 'example.com:080', port: '80' },
      ]) {
        const request = new Request(url, { headers: { host } });
        const requestHost = new URL(url).host;

        expect(() => validateRequest(request, new Set([requestHost]), false))
          .withContext(`Host: "${host}"`)
          .toThrowError(`Header "host" with value "${host}" is not allowed.`);
        expect(() => validateRequest(request, new Set([requestHost, `example.com:${port}`]), false))
          .withContext(`Host: "${host}"`)
          .not.toThrow();
      }
    });

    it('should pass when a host header with another hostname carries an allowed default port', () => {
      const request = new Request('https://proxy.example.com:8443', {
        headers: { host: 'example.com:443' },
      });

      expect(() =>
        validateRequest(request, new Set(['proxy.example.com:8443', 'example.com:443']), false),
      ).not.toThrow();
    });

    it('should use the default port of the protocol for a host header with another hostname and no port', () => {
      for (const { url, defaultPort } of [
        { url: 'https://proxy.example.com:8443', defaultPort: '443' },
        { url: 'http://proxy.example.com:8080', defaultPort: '80' },
      ]) {
        const { host: requestHost, port: requestPort } = new URL(url);
        const request = new Request(url, { headers: { host: 'example.com' } });

        expect(() =>
          validateRequest(request, new Set([requestHost, `example.com:${defaultPort}`]), false),
        )
          .withContext(url)
          .not.toThrow();
        expect(() =>
          validateRequest(request, new Set([requestHost, `example.com:${requestPort}`]), false),
        )
          .withContext(url)
          .toThrowError('Header "host" with value "example.com" is not allowed.');
      }
    });

    it('should validate the protocol of the URL before the headers', () => {
      const request = new Request('ftp://example.com', { headers: { host: 'evil.com' } });

      expect(() => validateRequest(request, allowedHosts, false)).toThrowError(
        'URL with protocol "ftp:" is not allowed.',
      );
    });

    it('should validate the hostname of the URL before the headers', () => {
      expect(() =>
        validateRequest(
          new Request('https://evil.com', { headers: { 'host': 'evil.com' } }),
          allowedHosts,
          false,
        ),
      ).toThrowError('URL with hostname "evil.com" is not allowed.');
      expect(() =>
        validateRequest(
          new Request('https://evil.com', { headers: { 'x-forwarded-host': 'example.com' } }),
          allowedHosts,
          false,
        ),
      ).toThrowError('URL with hostname "evil.com" is not allowed.');
      expect(() =>
        validateRequest(
          new Request('https://a!b.example.com', { headers: { 'host': 'example.com' } }),
          allowedHosts,
          true,
        ),
      ).toThrowError(
        'URL with hostname "a!b.example.com" contains characters that are not allowed.',
      );
    });

    it('should validate the port of the x-forwarded-host header', () => {
      const allowedHosts = new Set(['example.com:443']);
      const allowedRequest = new Request('https://example.com', {
        headers: { 'x-forwarded-host': 'example.com' },
      });
      const disallowedRequest = new Request('https://example.com', {
        headers: { 'x-forwarded-host': 'example.com:4000' },
      });

      expect(() => validateRequest(allowedRequest, allowedHosts, false)).not.toThrow();
      expect(() => validateRequest(disallowedRequest, allowedHosts, false)).toThrowError(
        'Header "x-forwarded-host" with value "example.com:4000" is not allowed.',
      );
    });

    it('should validate the port of the forwarded host parameter', () => {
      const request = new Request('https://proxy.example.com', {
        headers: { 'forwarded': 'host=example.com' },
      });

      expect(() =>
        validateRequest(request, new Set(['proxy.example.com', 'example.com:443']), false),
      ).not.toThrow();
      expect(() =>
        validateRequest(request, new Set(['proxy.example.com', 'example.com:80']), false),
      ).toThrowError('Header "Forwarded "host"" with value "example.com" is not allowed.');
    });
  });

  describe('sanitizeRequestHeaders', () => {
    it('should scrub unallowed proxy headers by default', () => {
      const req = new Request('http://example.com', {
        headers: {
          'host': 'example.com',
          'x-forwarded-host': 'evil.com',
          'x-forwarded-proto': 'https',
        },
      });
      const secured = sanitizeRequestHeaders(req, normalizeTrustProxyHeaders(undefined));

      expect(secured.headers.get('host')).toBe('example.com');
      expect(secured.headers.has('x-forwarded-host')).toBeFalse();
      expect(secured.headers.has('x-forwarded-proto')).toBeFalse();
    });

    it('should scrub unallowed proxy headers when trustProxyHeaders is false', () => {
      const req = new Request('http://example.com', {
        headers: {
          'host': 'example.com',
          'x-forwarded-host': 'evil.com',
          'x-forwarded-proto': 'https',
        },
      });
      const secured = sanitizeRequestHeaders(req, normalizeTrustProxyHeaders(false));

      expect(secured.headers.get('host')).toBe('example.com');
      expect(secured.headers.has('x-forwarded-host')).toBeFalse();
      expect(secured.headers.has('x-forwarded-proto')).toBeFalse();
    });

    it('should only retain allowed proxy headers when explicitly provided', () => {
      const req = new Request('http://example.com', {
        headers: {
          'host': 'example.com',
          'x-forwarded-host': 'proxy.com',
          'x-forwarded-proto': 'https',
        },
      });
      const secured = sanitizeRequestHeaders(req, normalizeTrustProxyHeaders(['x-forwarded-host']));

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
          'x-forwarded-email': 'user@example.com',
        },
      });
      const secured = sanitizeRequestHeaders(req, normalizeTrustProxyHeaders(true));

      expect(secured.headers.get('host')).toBe('example.com');
      expect(secured.headers.get('x-forwarded-host')).toBe('proxy.com');
      expect(secured.headers.get('x-forwarded-proto')).toBe('https');
      expect(secured.headers.get('x-forwarded-email')).toBe('user@example.com');
    });

    it('should not clone the request if no proxy headers need to be removed', () => {
      const req = new Request('http://example.com', {
        headers: { 'accept': 'application/json' },
      });
      const secured = sanitizeRequestHeaders(req, normalizeTrustProxyHeaders(false));

      expect(secured).toBe(req);
      expect(secured.headers.get('accept')).toBe('application/json');
    });

    it('should scrub unallowed forwarded header by default', () => {
      const req = new Request('http://example.com', {
        headers: {
          'host': 'example.com',
          'forwarded': 'host=evil.com;proto=https',
        },
      });
      const secured = sanitizeRequestHeaders(req, normalizeTrustProxyHeaders(undefined));

      expect(secured.headers.get('host')).toBe('example.com');
      expect(secured.headers.has('forwarded')).toBeFalse();
    });

    it('should retain allowed forwarded header when explicitly provided', () => {
      const req = new Request('http://example.com', {
        headers: {
          'host': 'example.com',
          'forwarded': 'host=proxy.com;proto=https',
        },
      });
      const secured = sanitizeRequestHeaders(req, normalizeTrustProxyHeaders(['forwarded']));

      expect(secured.headers.get('host')).toBe('example.com');
      expect(secured.headers.get('forwarded')).toBe('host=proxy.com;proto=https');
    });

    it('should transfer request body without teeing when removing unallowed headers', async () => {
      const req = new Request('http://example.com', {
        method: 'POST',
        body: 'test body',
        headers: {
          'host': 'example.com',
          'x-forwarded-host': 'evil.com',
        },
      });

      const secured = sanitizeRequestHeaders(req, normalizeTrustProxyHeaders(undefined));

      // The new request takes over the same body stream. `request.clone()` would tee it, and
      // `new Request(req, ...)` without a body would pipe it into a new stream.
      expect(secured.body).toBe(req.body);
      expect(await secured.text()).toBe('test body');
    });

    it('should list all untrusted proxy headers in a single warning', () => {
      const consoleWarnSpy = spyOn(console, 'warn');
      const req = new Request('http://example.com', {
        headers: {
          'host': 'example.com',
          'x-forwarded-host': 'evil.com',
          'x-forwarded-proto': 'https',
        },
      });

      sanitizeRequestHeaders(req, normalizeTrustProxyHeaders(undefined), true);

      expect(consoleWarnSpy).toHaveBeenCalledOnceWith(
        jasmine.stringContaining('"x-forwarded-host", "x-forwarded-proto".'),
      );
    });

    it('should not warn but still scrub untrusted proxy headers when warn is false', () => {
      const consoleWarnSpy = spyOn(console, 'warn');
      const req = new Request('http://example.com', {
        headers: {
          'host': 'example.com',
          'x-forwarded-host': 'evil.com',
        },
      });

      const secured = sanitizeRequestHeaders(req, normalizeTrustProxyHeaders(undefined), false);

      expect(consoleWarnSpy).not.toHaveBeenCalled();
      expect(secured.headers.has('x-forwarded-host')).toBeFalse();
    });

    it('should cap the number of untrusted proxy headers listed in the warning', () => {
      const consoleWarnSpy = spyOn(console, 'warn');
      const headers = new Headers({ 'host': 'example.com' });
      for (const suffix of 'abcdefghijklmno') {
        headers.set(`x-forwarded-${suffix}`, '1');
      }

      sanitizeRequestHeaders(
        new Request('http://example.com', { headers }),
        normalizeTrustProxyHeaders(undefined),
        true,
      );

      expect(consoleWarnSpy).toHaveBeenCalledOnceWith(
        jasmine.stringContaining('"x-forwarded-i", "x-forwarded-j" and 5 more.'),
      );
      expect(consoleWarnSpy).not.toHaveBeenCalledWith(jasmine.stringContaining('x-forwarded-k'));
    });

    it('should preserve abort signal when removing unallowed headers', () => {
      const controller = new AbortController();
      const req = new Request('http://example.com', {
        signal: controller.signal,
        headers: {
          'host': 'example.com',
          'x-forwarded-host': 'evil.com',
        },
      });

      const secured = sanitizeRequestHeaders(req, normalizeTrustProxyHeaders(undefined));

      controller.abort();
      expect(secured.signal.aborted).toBeTrue();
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

      const secured = sanitizeRequestHeaders(req, normalizeTrustProxyHeaders(undefined));
      await new Promise((resolve) => setTimeout(resolve));

      expect(secured).not.toBe(req);
      expect(pulls).toBe(0);
      expect(await secured.text()).toBe('payload');
    });
  });
});
