/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

/**
 * Ensures that a value thrown while handling a request or rendering the application is an `Error`.
 *
 * An application can throw or reject with any value, such as an `HttpErrorResponse` from a failed
 * `HttpClient` request. Passing non-`Error` values to server frameworks can cause unexpected
 * behavior, such as Express's `finalhandler` setting non-header properties from `err.headers` or
 * Fastify serializing the value as a `200 OK` JSON response.
 *
 * @param error - The value thrown by the application.
 * @returns The value itself when it is an `Error`, otherwise an `Error` with the value as its `cause`.
 */
export function ensureError(error: unknown): Error {
  return error instanceof Error
    ? error
    : new Error(
        'The application failed to render with a value that is not an Error instance. See its cause for the original value.',
        { cause: error },
      );
}
