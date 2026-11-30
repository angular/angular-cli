/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

/**
 * Ensures that a value thrown while rendering the application is an `Error`.
 *
 * An application can throw or reject with any value, such as the `HttpErrorResponse` of a failed
 * `HttpClient` request. Server frameworks build the error response from the properties of the
 * value they are given, for instance `status` and `headers`, so only an `Error` should reach them.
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
