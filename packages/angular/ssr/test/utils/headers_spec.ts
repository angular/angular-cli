/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  getFirstHeaderValue,
  isProxyHeaderAllowed,
  normalizeTrustProxyHeaders,
  parseForwardedHeader,
} from '../../src/utils/headers';

describe('Header Utils', () => {
  describe('getFirstHeaderValue', () => {
    it('should return the first trimmed value from a comma-separated string', () => {
      expect(getFirstHeaderValue('value1, value2, value3')).toBe('value1');
      expect(getFirstHeaderValue('  value1  , value2')).toBe('value1');
    });

    it('should return the trimmed value if it is a single string', () => {
      expect(getFirstHeaderValue('value1')).toBe('value1');
      expect(getFirstHeaderValue('  value1  ')).toBe('value1');
    });

    it('should return the first value from an array of strings', () => {
      expect(getFirstHeaderValue(['value1', 'value2'])).toBe('value1');
      expect(getFirstHeaderValue(['value1, value2', 'value3'])).toBe('value1');
    });

    it('should return undefined for null or undefined', () => {
      expect(getFirstHeaderValue(null)).toBeUndefined();
      expect(getFirstHeaderValue(undefined)).toBeUndefined();
    });

    it('should return empty string for empty, whitespace-only, or leading-comma values', () => {
      expect(getFirstHeaderValue('')).toBe('');
      expect(getFirstHeaderValue('   ')).toBe('');
      expect(getFirstHeaderValue(', value2')).toBe('');
      expect(getFirstHeaderValue([])).toBe('');
      expect(getFirstHeaderValue(['', 'value2'])).toBe('');
    });
  });

  describe('normalizeTrustProxyHeaders', () => {
    it('should return an empty set when input is undefined, false, or an empty array', () => {
      expect(normalizeTrustProxyHeaders(undefined)).toEqual(new Set());
      expect(normalizeTrustProxyHeaders(false)).toEqual(new Set());
      expect(normalizeTrustProxyHeaders([])).toEqual(new Set());
    });

    it('should return a set containing "*" when input is true', () => {
      expect(normalizeTrustProxyHeaders(true)).toEqual(new Set(['*']));
    });

    it('should return a set of lowercased header names for valid proxy headers', () => {
      expect(
        normalizeTrustProxyHeaders(['X-Forwarded-Host', 'X-Forwarded-Proto', 'Forwarded']),
      ).toEqual(new Set(['x-forwarded-host', 'x-forwarded-proto', 'forwarded']));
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
      expect(() => normalizeTrustProxyHeaders(['host'])).toThrowError(
        '"host" is not a valid proxy header. Trusted proxy headers must be "forwarded" or start with "x-forwarded-".',
      );
    });
  });

  describe('isProxyHeaderAllowed', () => {
    it('should return false when no proxy headers are trusted', () => {
      const trusted = normalizeTrustProxyHeaders(false);
      expect(isProxyHeaderAllowed('x-forwarded-host', trusted)).toBeFalse();
      expect(isProxyHeaderAllowed('forwarded', trusted)).toBeFalse();
    });

    it('should return true for any header when all proxy headers are trusted', () => {
      const trusted = normalizeTrustProxyHeaders(true);
      expect(isProxyHeaderAllowed('x-forwarded-host', trusted)).toBeTrue();
      expect(isProxyHeaderAllowed('X-Forwarded-Proto', trusted)).toBeTrue();
      expect(isProxyHeaderAllowed('forwarded', trusted)).toBeTrue();
    });

    it('should match explicitly trusted headers case-insensitively', () => {
      const trusted = normalizeTrustProxyHeaders(['X-Forwarded-Host', 'Forwarded']);
      expect(isProxyHeaderAllowed('x-forwarded-host', trusted)).toBeTrue();
      expect(isProxyHeaderAllowed('X-FORWARDED-HOST', trusted)).toBeTrue();
      expect(isProxyHeaderAllowed('Forwarded', trusted)).toBeTrue();
      expect(isProxyHeaderAllowed('x-forwarded-proto', trusted)).toBeFalse();
    });
  });

  describe('parseForwardedHeader', () => {
    describe('valid RFC 7239 inputs', () => {
      it('should return an empty null-prototype object for null, undefined, empty string, or empty array', () => {
        for (const input of [null, undefined, '', '   ', [], ', host=example.com']) {
          const parsed = parseForwardedHeader(input);
          expect(parsed).toEqual({});
          expect(Object.getPrototypeOf(parsed)).toBeNull();
        }
      });

      it('should parse standard RFC 7239 parameters', () => {
        expect(parseForwardedHeader('for=192.0.2.60;proto=http;by=203.0.113.43')).toEqual({
          for: '192.0.2.60',
          proto: 'http',
          by: '203.0.113.43',
        });
      });

      it('should parse quoted IPv6 addresses and ports', () => {
        expect(
          parseForwardedHeader('for="[2001:db8:cafe::17]:4711";host=example.com;proto=https'),
        ).toEqual({
          for: '[2001:db8:cafe::17]:4711',
          host: 'example.com',
          proto: 'https',
        });
      });

      it('should handle quoted commas and semicolons inside parameter values', () => {
        expect(parseForwardedHeader('by="a,b";host="example.com;extra";proto=https')).toEqual({
          by: 'a,b',
          host: 'example.com;extra',
          proto: 'https',
        });
      });

      it('should handle escaped quotes and escaped backslashes inside quoted strings', () => {
        expect(parseForwardedHeader('by="a\\"b";proto=https')).toEqual({
          by: 'a"b',
          proto: 'https',
        });
        expect(parseForwardedHeader('by="a\\\\";proto=https')).toEqual({
          by: 'a\\',
          proto: 'https',
        });
      });

      it('should stop at the first unquoted comma in multi-element headers', () => {
        expect(parseForwardedHeader('for=1.1.1.1;proto=http, for=2.2.2.2;proto=https')).toEqual({
          for: '1.1.1.1',
          proto: 'http',
        });
        // Duplicate keys or malformed syntax in later comma-separated elements must not affect the first element.
        expect(
          parseForwardedHeader('host=example.com;proto=https, host=a;host=b;bad="unclosed'),
        ).toEqual({
          host: 'example.com',
          proto: 'https',
        });
      });

      it('should handle optional whitespace around semicolons and equals signs', () => {
        expect(parseForwardedHeader('host=example.com; proto=https')).toEqual({
          host: 'example.com',
          proto: 'https',
        });
        expect(parseForwardedHeader('  host  =  example.com  ;  proto  =  "https"  ')).toEqual({
          host: 'example.com',
          proto: 'https',
        });
        expect(parseForwardedHeader('\thost\t=\texample.com\t;\tproto\t=\thttps\t')).toEqual({
          host: 'example.com',
          proto: 'https',
        });
      });

      it('should normalize parameter names to lowercase', () => {
        expect(parseForwardedHeader('Proto=https;HOST=example.com')).toEqual({
          proto: 'https',
          host: 'example.com',
        });
      });

      it('should preserve empty parameter values', () => {
        expect(parseForwardedHeader('proto=')).toEqual({ proto: '' });
        expect(parseForwardedHeader('host=; proto=https')).toEqual({
          host: '',
          proto: 'https',
        });
        expect(parseForwardedHeader('host=""; proto=https')).toEqual({
          host: '',
          proto: 'https',
        });
        expect(parseForwardedHeader('host= ; proto=https')).toEqual({
          host: '',
          proto: 'https',
        });
        expect(parseForwardedHeader('proto=, proto=https')).toEqual({
          proto: '',
        });
      });

      it('should ignore bare parameters without values and empty semicolon segments', () => {
        expect(parseForwardedHeader('host; proto=https')).toEqual({
          proto: 'https',
        });
        expect(parseForwardedHeader('host ; proto=https')).toEqual({
          proto: 'https',
        });
        expect(parseForwardedHeader(';host=example.com;;proto=https;')).toEqual({
          host: 'example.com',
          proto: 'https',
        });
      });

      it('should accept string[] inputs and join them with ", " matching Fetch Headers', () => {
        expect(parseForwardedHeader(['for=1.1.1.1;proto=http', 'for=2.2.2.2;proto=https'])).toEqual(
          {
            for: '1.1.1.1',
            proto: 'http',
          },
        );
        expect(
          parseForwardedHeader(['by="a,b";host=example.com;proto=https', 'host=other.com']),
        ).toEqual({
          by: 'a,b',
          host: 'example.com',
          proto: 'https',
        });
        expect(parseForwardedHeader(['', 'host=example.com'])).toEqual({});
      });

      it('should safely handle prototype property names without prototype collision', () => {
        const parsed = parseForwardedHeader(
          '__proto__=a;constructor=b;toString=c;hasOwnProperty=d;host=example.com',
        );
        expect(Object.getPrototypeOf(parsed)).toBeNull();
        expect(parsed['__proto__']).toBe('a');
        expect(parsed['constructor']).toBe('b');
        expect(parsed['tostring']).toBe('c');
        expect(parsed['hasownproperty']).toBe('d');
        expect(parsed['host']).toBe('example.com');
        expect(({} as Record<string, unknown>)['host']).toBeUndefined();
      });
    });

    describe('malformed and smuggling inputs', () => {
      it('should throw on duplicate parameter names within the same element', () => {
        expect(() => parseForwardedHeader('host=a;host=b')).toThrowError(
          /duplicate parameter "host"/,
        );
        expect(() => parseForwardedHeader('Host=a;HOST=b')).toThrowError(
          /duplicate parameter "host"/,
        );
        expect(() =>
          parseForwardedHeader('proto=https://evil.com/#;a="b,";proto=https'),
        ).toThrowError(/duplicate parameter "proto"/);
        expect(() => parseForwardedHeader('proto=;proto=https')).toThrowError(
          /duplicate parameter "proto"/,
        );
        expect(() => parseForwardedHeader('proto=https;proto=')).toThrowError(
          /duplicate parameter "proto"/,
        );
        expect(() => parseForwardedHeader('host=a;host=b, for=1.1.1.1')).toThrowError(
          /duplicate parameter "host"/,
        );
        expect(() => parseForwardedHeader(['host=a;host=b', 'host=c'])).toThrowError(
          /duplicate parameter "host"/,
        );
        expect(() => parseForwardedHeader('__proto__=a;__proto__=b')).toThrowError(
          /duplicate parameter "__proto__"/,
        );
        expect(() => parseForwardedHeader('constructor=a;constructor=b')).toThrowError(
          /duplicate parameter "constructor"/,
        );
      });

      it('should throw on unclosed quoted strings', () => {
        expect(() => parseForwardedHeader('host="example.com')).toThrowError(
          /unclosed quoted string/,
        );
        expect(() => parseForwardedHeader('proto=https;a="b,c')).toThrowError(
          /unclosed quoted string/,
        );
        expect(() => parseForwardedHeader('a="b\\"')).toThrowError(/unclosed quoted string/);
      });

      it('should throw on dangling escape backslashes in quoted strings', () => {
        expect(() => parseForwardedHeader('a="b\\')).toThrowError(/unterminated escape sequence/);
        expect(() => parseForwardedHeader('a="\\')).toThrowError(/unterminated escape sequence/);
      });

      it('should throw on quoted or otherwise invalid parameter names', () => {
        expect(() => parseForwardedHeader('"a,b"=c')).toThrowError(/invalid character/);
        expect(() => parseForwardedHeader('ho"st"=example.com')).toThrowError(/invalid character/);
        expect(() => parseForwardedHeader('a\\b=c')).toThrowError(/invalid character/);
        expect(() => parseForwardedHeader('=value')).toThrowError(/missing parameter name/);
        expect(() => parseForwardedHeader('host=example.com; =value')).toThrowError(
          /missing parameter name/,
        );
        expect(() => parseForwardedHeader('ho st=value; proto=https')).toThrowError(
          /unexpected character/,
        );
        expect(() => parseForwardedHeader('foo host=evil.com')).toThrowError(
          /unexpected character/,
        );
      });

      it('should throw on malformed whitespace-separated value tokens and invalid unquoted characters', () => {
        expect(() => parseForwardedHeader('proto=http "extra"')).toThrowError(
          /unexpected character/,
        );
        expect(() => parseForwardedHeader('proto="https" "extra"')).toThrowError(
          /unexpected character/,
        );
        expect(() => parseForwardedHeader('proto="https"extra')).toThrowError(
          /unexpected character/,
        );
        expect(() => parseForwardedHeader('proto=""extra')).toThrowError(/unexpected character/);
        expect(() => parseForwardedHeader('proto="" "extra"')).toThrowError(/unexpected character/);
        expect(() => parseForwardedHeader('proto=http =x')).toThrowError(/unexpected character/);
        expect(() => parseForwardedHeader('host=example.com extra; proto=https')).toThrowError(
          /unexpected character/,
        );
        expect(() => parseForwardedHeader('proto=http=x')).toThrowError(/invalid character/);
        expect(() => parseForwardedHeader('proto=ht"tp"s')).toThrowError(/invalid character/);
        expect(() => parseForwardedHeader('proto=http\\;host=evil.com')).toThrowError(
          /invalid character/,
        );
      });

      it('should throw on control characters', () => {
        expect(() => parseForwardedHeader('proto=http\r\n')).toThrowError(/invalid character/);
        expect(() => parseForwardedHeader('host="bad\nvalue"')).toThrowError(
          /invalid control character/,
        );
        expect(() => parseForwardedHeader('host="bad\\\n"')).toThrowError(
          /invalid control character/,
        );
      });
    });
  });
});
