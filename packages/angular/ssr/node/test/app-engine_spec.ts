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

import type { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { setAngularAppEngineManifest } from '../../src/manifest';
import { AngularNodeAppEngine } from '../src/app-engine';

describe('AngularNodeAppEngine', () => {
  let appEngine: AngularNodeAppEngine;

  beforeAll(() => {
    setAngularAppEngineManifest({
      allowedHosts: ['example.com'],
      entryPoints: {},
      basePath: '/',
      supportedLocales: { 'en-US': '' },
    });

    appEngine = new AngularNodeAppEngine();
  });

  it('should return 400 for an invalid request path', async () => {
    const consoleErrorSpy = spyOn(console, 'error');

    for (const url of [
      '/public\\..\\admin',
      '/admin//..',
      '/%2e%2e/admin',
      '/admin%2f..%2fpublic',
      '/admin#x/../public',
    ]) {
      const response = await appEngine.handle({
        headers: { host: 'example.com' },
        socket: new Socket(),
        url,
      } as unknown as IncomingMessage);

      expect(response?.status).withContext(url).toBe(400);
      expect(await response?.text())
        .withContext(url)
        .toBe('Invalid request.');
      expect(consoleErrorSpy)
        .withContext(url)
        .toHaveBeenCalledWith(jasmine.stringMatching('Invalid request URL path.'));
      consoleErrorSpy.calls.reset();
    }
  });
});
