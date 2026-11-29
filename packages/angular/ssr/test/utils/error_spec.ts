/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { ensureError } from '../../src/utils/error';

describe('Error Utils', () => {
  describe('ensureError', () => {
    it('should return the same instance when the value is an Error', () => {
      const error = new Error('Render error');

      expect(ensureError(error)).toBe(error);
    });

    it('should return the same instance when the value is an Error subclass', () => {
      class HttpError extends Error {
        readonly status = 503;
        readonly headers = { 'retry-after': '120' };
      }

      const typeError = new TypeError('Type error');
      const httpError = new HttpError('Service unavailable');

      expect(ensureError(typeError)).toBe(typeError);
      expect(ensureError(httpError)).toBe(httpError);
    });

    it('should return the same instance when the value is an AbortError DOMException', () => {
      const abortError = new DOMException('Request was aborted.', 'AbortError');

      expect(ensureError(abortError)).toBe(abortError);
    });

    it('should wrap primitives, null and undefined in an Error with the value as its cause', () => {
      for (const value of ['Render error', 503, false, Symbol('error'), null, undefined]) {
        const error = ensureError(value);

        expect(error).toBeInstanceOf(Error);
        expect(error.message).toMatch(/not an Error/);
        expect(error.cause).toBe(value);
      }
    });

    it('should wrap error-like plain objects in an Error with the object as its cause', () => {
      const errorLike = {
        name: 'HttpErrorResponse',
        message: 'Http failure response for http://localhost/api: 503 Service Unavailable',
        status: 503,
        headers: { lazyInit: undefined },
      };

      const error = ensureError(errorLike);

      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBe(errorLike as unknown as Error);
      expect(error.message).toMatch(/not an Error/);
      expect(error.cause).toBe(errorLike);
      // The message and the properties read by server frameworks are not copied from the value.
      expect(error.message).not.toContain(errorLike.message);
      expect('status' in error).toBeFalse();
      expect('headers' in error).toBeFalse();
    });
  });
});
