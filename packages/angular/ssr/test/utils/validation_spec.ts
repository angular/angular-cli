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
import { sanitizeRequestHeaders, validateRequest, validateUrl } from '../../src/utils/validation';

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

    it('should throw when unquoted values are followed by unexpected tokens', () => {
      expect(() => parseForwardedHeader('host=example.com extra; proto=https')).toThrowError(
        /Malformed "Forwarded" header/,
      );
    });

    it('should throw when parameter names contain spaces', () => {
      expect(() => parseForwardedHeader('ho st=value; proto=https')).toThrowError(
        /Malformed "Forwarded" header/,
      );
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
      expect(() => validateUrl(new URL('http://example.com'), allowedHosts)).not.toThrow();
    });

    it('should pass for wildcard allowed hostname', () => {
      expect(() => validateUrl(new URL('http://foo.google.com'), allowedHosts)).not.toThrow();
    });

    it('should throw for disallowed hostname', () => {
      expect(() => validateUrl(new URL('http://evil.com'), allowedHosts)).toThrowError(
        /URL with hostname "evil.com" is not allowed/,
      );
    });

    it('should match subdomains for wildcard', () => {
      expect(() => validateUrl(new URL('http://sub.foo.google.com'), allowedHosts)).not.toThrow();
    });

    it('should not match base domain for wildcard (*.google.com vs google.com)', () => {
      // Logic: hostname.endsWith('.google.com') -> 'google.com'.endsWith('.google.com') is false
      expect(() => validateUrl(new URL('http://google.com'), allowedHosts)).toThrowError(
        /URL with hostname "google.com" is not allowed/,
      );
    });

    it('should pass for all hostnames when "*" is used', () => {
      const allowedHosts = new Set(['*']);
      expect(() => validateUrl(new URL('http://example.com'), allowedHosts)).not.toThrow();
      expect(() => validateUrl(new URL('http://google.com'), allowedHosts)).not.toThrow();
      expect(() => validateUrl(new URL('http://evil.com'), allowedHosts)).not.toThrow();
    });

    it('should pass for https URLs with allowed hostnames', () => {
      expect(() => validateUrl(new URL('https://example.com/page'), allowedHosts)).not.toThrow();
    });

    it('should throw for non-HTTP(S) schemes', () => {
      const wildcardHosts = new Set(['*']);
      const disallowedUrls = [
        { url: 'ftp://example.com/page', protocol: 'ftp:' },
        { url: 'javascript://example.com/page', protocol: 'javascript:' },
        { url: 'file:///etc/passwd', protocol: 'file:' },
        { url: 'data:text/html,hello', protocol: 'data:' },
      ];

      for (const { url, protocol } of disallowedUrls) {
        expect(() => validateUrl(new URL(url), allowedHosts))
          .withContext(`URL: "${url}"`)
          .toThrowError(`URL with protocol "${protocol}" is not allowed.`);
        expect(() => validateUrl(new URL(url), wildcardHosts))
          .withContext(`URL (wildcard): "${url}"`)
          .toThrowError(`URL with protocol "${protocol}" is not allowed.`);
      }
    });

    it('should throw for URLs containing credentials', () => {
      const wildcardHosts = new Set(['*']);
      const urlsWithCredentials = [
        'http://user:pass@example.com/',
        'http://user@example.com/',
        'http://:pass@example.com/',
        'https://user:pass@foo.google.com/page',
      ];

      for (const url of urlsWithCredentials) {
        expect(() => validateUrl(new URL(url), allowedHosts))
          .withContext(`URL: "${url}"`)
          .toThrowError('URL must not contain credentials.');
        expect(() => validateUrl(new URL(url), wildcardHosts))
          .withContext(`URL (wildcard): "${url}"`)
          .toThrowError('URL must not contain credentials.');
      }
    });

    it('should throw for hostnames containing commas even under wildcard allowedHosts', () => {
      expect(() =>
        validateUrl(new URL('http://sub.google.com,.google.com/'), allowedHosts),
      ).toThrowError(
        'URL with hostname "sub.google.com,.google.com" contains characters that are not allowed.',
      );
      expect(() =>
        validateUrl(new URL('http://sub.google.com,.google.com/'), new Set(['*'])),
      ).toThrowError(
        'URL with hostname "sub.google.com,.google.com" contains characters that are not allowed.',
      );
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

    it('should throw for non-HTTP(S) schemes in request URL', () => {
      for (const { url, protocol } of [
        { url: 'ftp://example.com/page', protocol: 'ftp:' },
        { url: 'javascript://example.com/page', protocol: 'javascript:' },
      ]) {
        const req = new Request(url);
        expect(() => validateRequest(req, allowedHosts, false))
          .withContext(`URL: "${url}"`)
          .toThrowError(`URL with protocol "${protocol}" is not allowed.`);
        expect(() => validateRequest(req, new Set(['*']), false))
          .withContext(`URL (wildcard): "${url}"`)
          .toThrowError(`URL with protocol "${protocol}" is not allowed.`);
        expect(() => validateRequest(req, allowedHosts, true))
          .withContext(`URL (disableHostCheck): "${url}"`)
          .toThrowError(`URL with protocol "${protocol}" is not allowed.`);
      }
    });

    it('should throw for request URL containing credentials', () => {
      // Undici's `new Request(...)` rejects credentialed URLs, so pass a Request-like object
      // to verify `validateRequest` enforces the check directly as defense in depth.
      const req = {
        url: 'http://user:pass@example.com/',
        headers: new Headers(),
      } as Request;

      expect(() => validateRequest(req, allowedHosts, false)).toThrowError(
        'URL must not contain credentials.',
      );
      expect(() => validateRequest(req, allowedHosts, true)).toThrowError(
        'URL must not contain credentials.',
      );
    });

    it('should throw if host header contains a comma under wildcard allowedHosts', () => {
      const wildcardSubdomain = new Set(['*.good.com']);
      const wildcardAll = new Set(['*']);
      const payloads = ['sub.good.com,.good.com/injected#', 'sub.good.com,.good.com'];

      for (const host of payloads) {
        const req = new Request('https://sub.good.com/page', {
          headers: { 'host': host },
        });

        expect(() => validateRequest(req, wildcardSubdomain, false))
          .withContext(`Host (*.good.com): "${host}"`)
          .toThrowError(
            `Header "host" with value "${host}" contains characters that are not allowed.`,
          );
        expect(() => validateRequest(req, wildcardAll, false))
          .withContext(`Host (*): "${host}"`)
          .toThrowError(
            `Header "host" with value "${host}" contains characters that are not allowed.`,
          );
      }
    });

    it('should throw if host header contains multiple comma-separated values', () => {
      const req = new Request('http://example.com', {
        headers: { 'host': 'example.com, evil.com' },
      });

      expect(() => validateRequest(req, allowedHosts, false)).toThrowError(
        'Header "host" contains an invalid value and cannot be parsed.',
      );
    });

    it('should throw if host header contains trailing or userinfo delimiter characters', () => {
      for (const host of [
        'example.com/',
        'example.com?',
        'example.com#',
        '@example.com',
        'example.com\\bad',
      ]) {
        const req = new Request('http://example.com', {
          headers: { 'host': host },
        });

        expect(() => validateRequest(req, allowedHosts, false))
          .withContext(`Host: "${host}"`)
          .toThrowError(
            `Header "host" with value "${host}" contains characters that are not allowed.`,
          );
      }
    });

    it('should throw if host header is empty', () => {
      const req = new Request('http://example.com', {
        headers: { 'host': '' },
      });

      expect(() => validateRequest(req, allowedHosts, false)).toThrowError(
        'Header "host" contains an invalid value and cannot be parsed.',
      );
    });

    it('should throw if x-forwarded-host is empty or starts with a comma', () => {
      for (const xForwardedHost of ['', ', foo']) {
        const req = new Request('http://example.com', {
          headers: { 'x-forwarded-host': xForwardedHost },
        });

        expect(() => validateRequest(req, allowedHosts, false))
          .withContext(`X-Forwarded-Host: "${xForwardedHost}"`)
          .toThrowError(
            'Header "x-forwarded-host" contains an invalid value and cannot be parsed.',
          );
      }
    });

    it('should pass for valid comma-separated x-forwarded-host', () => {
      const req = new Request('http://example.com', {
        headers: { 'x-forwarded-host': 'example.com, proxy.internal' },
      });

      expect(() => validateRequest(req, allowedHosts, false)).not.toThrow();
    });

    it('should throw if forwarded host or proto parameter is empty', () => {
      for (const forwarded of ['host=', 'host=""', 'host=;proto=https']) {
        const req = new Request('http://example.com', {
          headers: { 'forwarded': forwarded },
        });

        expect(() => validateRequest(req, allowedHosts, false))
          .withContext(`Forwarded: "${forwarded}"`)
          .toThrowError(
            'Header "Forwarded "host"" contains an invalid value and cannot be parsed.',
          );
      }

      for (const forwarded of ['proto=', 'proto=""', 'host=example.com;proto=']) {
        const req = new Request('http://example.com', {
          headers: { 'forwarded': forwarded },
        });

        expect(() => validateRequest(req, allowedHosts, false))
          .withContext(`Forwarded: "${forwarded}"`)
          .toThrowError('Header "forwarded" proto parameter must be either "http" or "https".');
      }
    });

    it('should throw if x-forwarded-proto, x-forwarded-port, or x-forwarded-prefix is empty or starts with a comma', () => {
      for (const value of ['', ', https']) {
        const req = new Request('http://example.com', {
          headers: { 'x-forwarded-proto': value },
        });
        expect(() => validateRequest(req, allowedHosts, false))
          .withContext(`X-Forwarded-Proto: "${value}"`)
          .toThrowError('Header "x-forwarded-proto" must be either "http" or "https".');
      }

      for (const value of ['', ', 443']) {
        const req = new Request('http://example.com', {
          headers: { 'x-forwarded-port': value },
        });
        expect(() => validateRequest(req, allowedHosts, false))
          .withContext(`X-Forwarded-Port: "${value}"`)
          .toThrowError('Header "x-forwarded-port" must be a numeric value.');
      }

      for (const value of ['', ', /app']) {
        const req = new Request('http://example.com', {
          headers: { 'x-forwarded-prefix': value },
        });
        expect(() => validateRequest(req, allowedHosts, false))
          .withContext(`X-Forwarded-Prefix: "${value}"`)
          .toThrowError(
            'Header "x-forwarded-prefix" is invalid. It must start with a "/" and contain ' +
              'only alphanumeric characters, hyphens, and underscores, separated by single slashes.',
          );
      }
    });

    it('should throw for quoted-comma forwarded header bypass payloads', () => {
      const goodHosts = new Set(['good.com']);
      const payloads = [
        'proto=https://good.com/injected#;a="b,";proto=https',
        'host=good.com/injected#;a="b,";host=good.com',
        'proto="https://good.com/injected#,x";proto=https',
        'host="good.com',
        'proto="https\\',
        'proto=https;proto=',
        'host=good.com;host=',
      ];

      for (const forwarded of payloads) {
        const req = new Request('https://good.com/page', {
          headers: { 'forwarded': forwarded },
        });

        expect(() => validateRequest(req, goodHosts, false))
          .withContext(`Forwarded: "${forwarded}"`)
          .toThrowError(/Malformed "Forwarded" header/);
      }
    });

    it('should pass for legitimate RFC 7239 forwarded headers with quoted commas and multiple elements', () => {
      const goodHosts = new Set(['good.com']);
      const validHeaders = [
        'by="a,b";host=good.com;proto=https',
        'host=good.com;proto=https, for=192.0.2.60;host=evil.com;proto=http',
        'for="[2001:db8:cafe::17]:4711";host="good.com:8443";proto=https',
      ];

      for (const forwarded of validHeaders) {
        const req = new Request('https://good.com/page', {
          headers: { 'forwarded': forwarded },
        });

        expect(() => validateRequest(req, goodHosts, false))
          .withContext(`Forwarded: "${forwarded}"`)
          .not.toThrow();
      }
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

      // In the Fetch specification, calling `request.clone()` tees the body stream and leaves
      // `req.bodyUsed` as `false`. Passing `req` directly to `new Request(req, ...)` transfers the
      // underlying stream without teeing, immediately marking `req.bodyUsed` as `true`.
      expect(req.bodyUsed).toBeTrue();
      expect(await secured.text()).toBe('test body');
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
  });
});
