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

import { Component, OnDestroy, provideZonelessChangeDetection } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { setTimeout } from 'node:timers/promises';
import { renderAngular } from '../../src/utils/ng';

const BASE_HTML = '<html><head></head><body><app-root></app-root></body></html>';

describe('renderAngular', () => {
  it('should log errors thrown by destroy hooks instead of leaving them uncaught', async () => {
    const error = new Error('Destroy hook error');
    const consoleErrorSpy = spyOn(console, 'error');

    @Component({
      selector: 'app-root',
      template: 'Destroy hook error works',
    })
    class AppComponent implements OnDestroy {
      ngOnDestroy(): void {
        throw error;
      }
    }

    const result = await renderAngular(
      BASE_HTML,
      (context) =>
        bootstrapApplication(
          AppComponent,
          { providers: [provideZonelessChangeDetection()] },
          context,
        ),
      new URL('http://localhost/'),
      [],
      'ssr',
    );

    expect(result).toEqual(jasmine.objectContaining({ content: jasmine.any(Function) }));
    if (!('content' in result)) {
      return;
    }

    expect(await result.content()).toContain('Destroy hook error works');

    // The platform is destroyed in a macrotask scheduled once the content is rendered.
    await setTimeout(0);
    await setTimeout(0);

    expect(consoleErrorSpy).toHaveBeenCalledOnceWith(
      'An error occurred while destroying the platform.',
      error,
    );
  });
});
