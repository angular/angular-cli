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

import { HttpErrorResponse } from '@angular/common/http';
import { CommonEngine } from '../src/common-engine/common-engine';

describe('CommonEngine', () => {
  const renderOptions = {
    document: '<html><head></head><body><app-root></app-root></body></html>',
    url: 'http://localhost/',
  };

  let commonEngine: CommonEngine;

  beforeEach(() => {
    commonEngine = new CommonEngine({ allowedHosts: ['localhost'] });
  });

  it('should reject with an Error when the application rejects with a non-Error value', async () => {
    const errorResponse = new HttpErrorResponse({ status: 503 });
    const render = commonEngine.render({
      ...renderOptions,
      bootstrap: () => Promise.reject(errorResponse),
    });

    await expectAsync(render).toBeRejectedWithError(Error, /not an Error/);
    await expectAsync(render).toBeRejectedWith(
      jasmine.objectContaining({ cause: jasmine.is(errorResponse) }),
    );
  });

  it('should reject with the original error when the application rejects with an Error', async () => {
    const error = new Error('Bootstrap error');

    await expectAsync(
      commonEngine.render({ ...renderOptions, bootstrap: () => Promise.reject(error) }),
    ).toBeRejectedWith(jasmine.is(error));
  });

  it('should reject a URL with a backslash or a dot segment in its host or path', async () => {
    spyOn(console, 'error');
    const bootstrap = jasmine.createSpy('bootstrap');
    const urls = [
      'http://localhost/public\\..\\admin',
      'http://localhost\\admin?/public',
      '/public\\..\\admin',
      'http://localhost/admin//..',
      '/admin//..',
      'http://localhost/public/.\t./admin',
    ];

    for (const url of urls) {
      await expectAsync(commonEngine.render({ ...renderOptions, url, bootstrap }))
        .withContext(url)
        .toBeRejectedWithError(
          Error,
          'URL must not contain a backslash or a dot segment in its host or path.',
        );
    }

    expect(bootstrap).not.toHaveBeenCalled();
  });

  it('should allow a backslash in the query string', async () => {
    const error = new Error('Bootstrap error');

    await expectAsync(
      commonEngine.render({
        ...renderOptions,
        url: 'http://localhost/search?q=a\\b',
        bootstrap: () => Promise.reject(error),
      }),
    ).toBeRejectedWith(jasmine.is(error));
  });
});
