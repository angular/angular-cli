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
import { Component, REQUEST, inject, provideAppInitializer } from '@angular/core';
import { destroyAngularServerApp, getOrCreateAngularServerApp } from '../src/app';
import { AngularAppEngine } from '../src/app-engine';
import { setAngularAppEngineManifest } from '../src/manifest';
import { RenderMode } from '../src/routes/route-config';
import { setAngularAppTestingManifest } from './testing-utils';

@Component({
  selector: 'app-home',
  template: 'Home works',
})
class TestHomeComponent {
  private request = inject(REQUEST);
  constructor() {
    // Force header access to trigger validation
    this.request?.headers.get('host');
    this.request?.headers.get('x-forwarded-host');
  }
}

function createEntryPoint(locale: string) {
  return async () => {
    @Component({
      selector: `app-home-${locale}`,
      template: `Home works ${locale.toUpperCase()}`,
    })
    class HomeComponent {}

    @Component({
      selector: `app-ssr-${locale}`,
      template: `SSR works ${locale.toUpperCase()}`,
    })
    class SSRComponent {}

    @Component({
      selector: `app-ssg-${locale}`,
      template: `SSG works ${locale.toUpperCase()}`,
    })
    class SSGComponent {}

    setAngularAppTestingManifest(
      [
        { path: 'ssg', component: SSGComponent },
        { path: 'ssg-non-ascii/دليل', component: SSGComponent },
        { path: 'ssr', component: SSRComponent },
        { path: '', component: HomeComponent },
      ],
      [
        { path: 'ssg', renderMode: RenderMode.Prerender },
        { path: 'ssg-non-ascii/دليل', renderMode: RenderMode.Prerender },
        { path: '**', renderMode: RenderMode.Server },
      ],
      '/' + locale,
      {
        'ssg/index.html': {
          size: 25,
          hash: 'f799132d0a09e0fef93c68a12e443527700eb59e6f67fcb7854c3a60ff082fde',
          text: async () => `<html>
            <head>
              <title>SSG page</title>
              <base href="/${locale}" />
            </head>
            <body>
              SSG works ${locale.toUpperCase()}
            </body>
          </html>
        `,
        },
        'ssg-non-ascii/دليل/index.html': {
          size: 35,
          hash: 'a1b2c3d4e5f6',
          text: async () => `<html>
            <head>
              <title>SSG non-ascii page</title>
              <base href="/${locale}" />
            </head>
            <body>
              SSG non-ascii works ${locale.toUpperCase()}
            </body>
          </html>
        `,
        },
      },
      locale,
    );

    return {
      ɵgetOrCreateAngularServerApp: getOrCreateAngularServerApp,
      ɵdestroyAngularServerApp: destroyAngularServerApp,
    };
  };
}

describe('AngularAppEngine', () => {
  let appEngine: AngularAppEngine;

  describe('Localized app', () => {
    beforeAll(() => {
      setAngularAppEngineManifest({
        allowedHosts: ['example.com'],
        // Note: Although we are testing only one locale, we need to configure two or more
        // to ensure that we test a different code path.
        entryPoints: {
          it: createEntryPoint('it'),
          en: createEntryPoint('en'),
        },
        supportedLocales: { 'it': 'it', 'en': 'en' },
        basePath: '/',
      });

      appEngine = new AngularAppEngine({ trustProxyHeaders: true });
    });

    describe('handle', () => {
      it('should return null for requests to unknown pages', async () => {
        const request = new Request('https://example.com/unknown/page');
        const response = await appEngine.handle(request);
        expect(response).toBeNull();
      });

      it('should return null for requests with unknown locales', async () => {
        const request = new Request('https://example.com/es/ssr');
        const response = await appEngine.handle(request);
        expect(response).toBeNull();
      });

      it('should return a rendered page with correct locale', async () => {
        const request = new Request('https://example.com/it/ssr');
        const response = await appEngine.handle(request);
        expect(await response?.text()).toContain('SSR works IT');
      });

      it('should correctly render the content when the URL ends with "index.html" with correct locale', async () => {
        const request = new Request('https://example.com/it/ssr/index.html');
        const response = await appEngine.handle(request);
        expect(await response?.text()).toContain('SSR works IT');
        expect(response?.headers?.get('Content-Language')).toBe('it');
      });

      it('should return a serve prerendered page with correct locale', async () => {
        const request = new Request('https://example.com/it/ssg');
        const response = await appEngine.handle(request);
        expect(await response?.text()).toContain('SSG works IT');
        expect(response?.headers?.get('Content-Language')).toBe('it');
      });

      it('should correctly serve the prerendered content when the URL ends with "index.html" with correct locale', async () => {
        const request = new Request('https://example.com/it/ssg/index.html');
        const response = await appEngine.handle(request);
        expect(await response?.text()).toContain('SSG works IT');
      });

      it('should return a served prerendered page for non-ASCII routes with correct locale', async () => {
        const request = new Request(
          'https://example.com/it/ssg-non-ascii/%D8%AF%D9%84%D9%8A%D9%84',
        );
        const response = await appEngine.handle(request);
        expect(await response?.text()).toContain('SSG non-ascii works IT');
        expect(response?.headers?.get('Content-Language')).toBe('it');
      });

      it('should return null for requests to unknown pages in a locale', async () => {
        const request = new Request('https://example.com/it/unknown/page');
        const response = await appEngine.handle(request);
        expect(response).toBeNull();
      });

      it('should redirect to the highest priority locale when the URL is "/"', async () => {
        const request = new Request('https://example.com', {
          headers: { 'Accept-Language': 'fr-CH, fr;q=0.9, it;q=0.8, en;q=0.7, *;q=0.5' },
        });
        const response = await appEngine.handle(request);
        expect(response?.status).toBe(302);
        expect(response?.headers.get('Location')).toBe('/it');
        expect(response?.headers.get('Vary')).toBe('X-Forwarded-Prefix, Accept-Language');
      });

      it('should include forwarded prefix in locale redirect location when present', async () => {
        const request = new Request('https://example.com', {
          headers: {
            'Accept-Language': 'it',
            'X-Forwarded-Prefix': '/app',
          },
        });

        const response = await appEngine.handle(request);
        expect(response?.status).toBe(302);
        expect(response?.headers.get('Location')).toBe('/app/it');
        expect(response?.headers.get('Vary')).toBe('X-Forwarded-Prefix, Accept-Language');
      });

      it('should only use the first value of the forwarded prefix in locale redirect location', async () => {
        const request = new Request('https://example.com', {
          headers: {
            'Accept-Language': 'it',
            'X-Forwarded-Prefix': '/app, /"<other>',
          },
        });

        const response = await appEngine.handle(request);
        expect(response?.status).toBe(302);
        expect(response?.headers.get('Location')).toBe('/app/it');
      });

      it('should completely ignore proxy headers if not allowed', async () => {
        const strictEngine = new AngularAppEngine({ trustProxyHeaders: false });
        const request = new Request('https://example.com', {
          headers: {
            'Accept-Language': 'it',
            'X-Forwarded-Prefix': '/app',
          },
        });

        // The strictEngine will ignore the prefix
        const response = await strictEngine.handle(request);
        expect(response?.status).toBe(302);
        expect(response?.headers.get('Location')).toBe('/it');
      });

      it('should return null for requests to file-like resources in a locale', async () => {
        const request = new Request('https://example.com/it/logo.png');
        const response = await appEngine.handle(request);
        expect(response).toBeNull();
      });
    });
  });

  describe('Localized app with single locale', () => {
    beforeAll(() => {
      setAngularAppEngineManifest({
        allowedHosts: ['example.com'],
        entryPoints: {
          it: createEntryPoint('it'),
        },
        supportedLocales: { 'it': 'it' },
        basePath: '/',
      });

      appEngine = new AngularAppEngine();
    });

    describe('handle', () => {
      it('should return null for requests to unknown pages', async () => {
        const request = new Request('https://example.com/unknown/page');
        const response = await appEngine.handle(request);
        expect(response).toBeNull();
      });

      it('should return a rendered page with correct locale', async () => {
        const request = new Request('https://example.com/it/ssr');
        const response = await appEngine.handle(request);
        expect(await response?.text()).toContain('SSR works IT');
      });

      it('should correctly render the content when the URL ends with "index.html" with correct locale', async () => {
        const request = new Request('https://example.com/it/ssr/index.html');
        const response = await appEngine.handle(request);
        expect(await response?.text()).toContain('SSR works IT');
        expect(response?.headers?.get('Content-Language')).toBe('it');
      });

      it('should return a serve prerendered page with correct locale', async () => {
        const request = new Request('https://example.com/it/ssg');
        const response = await appEngine.handle(request);
        expect(await response?.text()).toContain('SSG works IT');
        expect(response?.headers?.get('Content-Language')).toBe('it');
      });

      it('should correctly serve the prerendered content when the URL ends with "index.html" with correct locale', async () => {
        const request = new Request('https://example.com/it/ssg/index.html');
        const response = await appEngine.handle(request);
        expect(await response?.text()).toContain('SSG works IT');
      });

      it('should return null for requests to unknown pages in a locale', async () => {
        const request = new Request('https://example.com/it/unknown/page');
        const response = await appEngine.handle(request);
        expect(response).toBeNull();
      });

      it('should return null for requests to file-like resources in a locale', async () => {
        const request = new Request('https://example.com/it/logo.png');
        const response = await appEngine.handle(request);
        expect(response).toBeNull();
      });
    });
  });

  describe('Non-localized app', () => {
    beforeAll(() => {
      @Component({
        selector: 'app-home',
        template: `Home works`,
      })
      class HomeComponent {}

      setAngularAppEngineManifest({
        allowedHosts: ['example.com'],
        entryPoints: {
          '': async () => {
            setAngularAppTestingManifest(
              [{ path: 'home', component: HomeComponent }],
              [{ path: '**', renderMode: RenderMode.Server }],
            );

            return {
              ɵgetOrCreateAngularServerApp: getOrCreateAngularServerApp,
              ɵdestroyAngularServerApp: destroyAngularServerApp,
            };
          },
        },
        basePath: '/',
        supportedLocales: { 'en-US': '' },
      });

      appEngine = new AngularAppEngine();
    });

    it('should return null for requests to file-like resources', async () => {
      const request = new Request('https://example.com/logo.png');
      const response = await appEngine.handle(request);
      expect(response).toBeNull();
    });

    it('should return null for requests to unknown pages', async () => {
      const request = new Request('https://example.com/unknown/page');
      const response = await appEngine.handle(request);
      expect(response).toBeNull();
    });

    it('should return a rendered page for known paths', async () => {
      const request = new Request('https://example.com/home');
      const response = await appEngine.handle(request);
      expect(await response?.text()).toContain('Home works');
    });

    it('should correctly render the content when the URL ends with "index.html"', async () => {
      const request = new Request('https://example.com/home/index.html');
      const response = await appEngine.handle(request);
      expect(await response?.text()).toContain('Home works');
    });
  });

  describe('App that rejects while bootstrapping', () => {
    let rejectWith: unknown;
    let entryPointRejectWith: unknown;

    beforeAll(() => {
      @Component({
        selector: 'app-home',
        template: `Home works`,
      })
      class HomeComponent {}

      setAngularAppEngineManifest({
        allowedHosts: ['example.com'],
        entryPoints: {
          '': async () => {
            if (entryPointRejectWith !== undefined) {
              throw entryPointRejectWith;
            }

            setAngularAppTestingManifest(
              [{ path: 'home', component: HomeComponent }],
              [{ path: '**', renderMode: RenderMode.Server }],
              undefined,
              undefined,
              undefined,
              undefined,
              [
                provideAppInitializer(() =>
                  rejectWith === undefined ? undefined : Promise.reject(rejectWith),
                ),
              ],
            );

            return {
              ɵgetOrCreateAngularServerApp: getOrCreateAngularServerApp,
              ɵdestroyAngularServerApp: destroyAngularServerApp,
            };
          },
        },
        basePath: '/',
        supportedLocales: { 'en-US': '' },
      });
    });

    beforeEach(() => {
      rejectWith = undefined;
      entryPointRejectWith = undefined;
      // A new engine loads the entry point again, which resets the server app and its routes.
      appEngine = new AngularAppEngine();
      spyOn(console, 'error');
    });

    it('should reject with an Error when loading the entry point rejects with a non-Error value', async () => {
      entryPointRejectWith = 'Entry point error';

      const handle = appEngine.handle(new Request('https://example.com/home'));

      await expectAsync(handle).toBeRejectedWithError(Error, /not an Error/);
      await expectAsync(handle).toBeRejectedWith(
        jasmine.objectContaining({ cause: jasmine.is(entryPointRejectWith) }),
      );
    });

    it('should reject with an Error when route extraction rejects with a non-Error value', async () => {
      rejectWith = new HttpErrorResponse({ status: 503 });

      const handle = appEngine.handle(new Request('https://example.com/home'));

      await expectAsync(handle).toBeRejectedWithError(Error, /not an Error/);
      await expectAsync(handle).toBeRejectedWith(
        jasmine.objectContaining({ cause: jasmine.is(rejectWith) }),
      );
    });

    it('should reject with an Error when rendering rejects with a non-Error value', async () => {
      // Routes are extracted by the first request, so the second one only renders.
      const response = await appEngine.handle(new Request('https://example.com/home'));
      expect(await response?.text()).toContain('Home works');

      rejectWith = new HttpErrorResponse({ status: 503 });

      const handle = appEngine.handle(new Request('https://example.com/home'));

      await expectAsync(handle).toBeRejectedWithError(Error, /not an Error/);
      await expectAsync(handle).toBeRejectedWith(
        jasmine.objectContaining({ cause: jasmine.is(rejectWith) }),
      );
    });

    it('should reject with the original error when the app rejects with an Error', async () => {
      rejectWith = new Error('Bootstrap error');

      await expectAsync(appEngine.handle(new Request('https://example.com/home'))).toBeRejectedWith(
        jasmine.is(rejectWith),
      );
    });
  });

  describe('Invalid host headers', () => {
    let consoleErrorSpy: jasmine.Spy;

    beforeAll(() => {
      setAngularAppEngineManifest({
        allowedHosts: ['example.com'],
        entryPoints: {
          '': async () => {
            setAngularAppTestingManifest(
              [{ path: 'home', component: TestHomeComponent }],
              [{ path: '**', renderMode: RenderMode.Server }],
            );

            return {
              ɵgetOrCreateAngularServerApp: getOrCreateAngularServerApp,
              ɵdestroyAngularServerApp: destroyAngularServerApp,
            };
          },
        },
        basePath: '/',
        supportedLocales: { 'en-US': '' },
      });

      appEngine = new AngularAppEngine({ trustProxyHeaders: true });
    });

    beforeEach(() => {
      consoleErrorSpy = spyOn(console, 'error');
    });

    it('should return 400 when disallowed host', async () => {
      const request = new Request('https://evil.com');
      const response = await appEngine.handle(request);
      expect(response).not.toBeNull();
      expect(response?.status).toBe(400);
      expect(await response?.text()).toContain('URL with hostname "evil.com" is not allowed.');
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        jasmine.stringMatching('URL with hostname "evil.com" is not allowed.'),
      );
    });

    it('should return 400 when disallowed host header', async () => {
      const request = new Request('https://example.com/home', {
        headers: { 'host': 'evil.com' },
      });
      const response = await appEngine.handle(request);
      expect(response).not.toBeNull();
      expect(response?.status).toBe(400);
      expect(await response?.text()).toContain(
        'Header "host" with value "evil.com" is not allowed.',
      );
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        jasmine.stringMatching('Header "host" with value "evil.com" is not allowed.'),
      );
    });

    it('should return 400 when disallowed x-forwarded-host header', async () => {
      const request = new Request('https://example.com/home', {
        headers: { 'x-forwarded-host': 'evil.com' },
      });
      const response = await appEngine.handle(request);
      expect(response).not.toBeNull();
      expect(response?.status).toBe(400);
      expect(await response?.text()).toContain(
        'Header "x-forwarded-host" with value "evil.com" is not allowed.',
      );
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        jasmine.stringMatching('Header "x-forwarded-host" with value "evil.com" is not allowed.'),
      );
    });

    it('should return 400 when host with path separator', async () => {
      const request = new Request('https://example.com/home', {
        headers: { 'host': 'example.com/evil' },
      });
      const response = await appEngine.handle(request);
      expect(response).not.toBeNull();
      expect(response?.status).toBe(400);
      expect(await response?.text()).toContain(
        'Header "host" with value "example.com/evil" contains characters that are not allowed.',
      );
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        jasmine.stringMatching(
          'Header "host" with value "example.com/evil" contains characters that are not allowed.',
        ),
      );
    });

    it('should return 400 when forwarded header has quoted comma and duplicate proto', async () => {
      const request = new Request('https://example.com/home', {
        headers: {
          'forwarded': 'proto=https://example.com/injected#;a="b,";proto=https',
        },
      });
      const response = await appEngine.handle(request);
      expect(response).not.toBeNull();
      expect(response?.status).toBe(400);
      expect(consoleErrorSpy).toHaveBeenCalled();
    });

    it('should return 400 when forwarded header has quoted comma and duplicate host', async () => {
      const request = new Request('https://example.com/home', {
        headers: {
          'forwarded': 'host=example.com/injected#;a="b,";host=example.com',
        },
      });
      const response = await appEngine.handle(request);
      expect(response).not.toBeNull();
      expect(response?.status).toBe(400);
      expect(consoleErrorSpy).toHaveBeenCalled();
    });

    it('should return 400 when forwarded header has an unclosed quote', async () => {
      const request = new Request('https://example.com/home', {
        headers: {
          'forwarded': 'host="example.com;proto=https',
        },
      });
      const response = await appEngine.handle(request);
      expect(response).not.toBeNull();
      expect(response?.status).toBe(400);
      expect(consoleErrorSpy).toHaveBeenCalled();
    });

    it('should return 400 when forwarded header has empty proto or host parameter', async () => {
      for (const forwarded of ['proto=;host=example.com', 'host=;proto=https']) {
        consoleErrorSpy.calls.reset();
        const request = new Request('https://example.com/home', {
          headers: { 'forwarded': forwarded },
        });
        const response = await appEngine.handle(request);
        expect(response).withContext(`forwarded: "${forwarded}"`).not.toBeNull();
        expect(response?.status).withContext(`forwarded: "${forwarded}"`).toBe(400);
        expect(consoleErrorSpy).withContext(`forwarded: "${forwarded}"`).toHaveBeenCalled();
      }
    });

    it('should allow valid RFC 7239 forwarded header with quoted comma', async () => {
      const request = new Request('https://example.com/home', {
        headers: {
          'forwarded': 'by="a,b";host=example.com;proto=https',
        },
      });
      const response = await appEngine.handle(request);
      expect(response).not.toBeNull();
      expect(response?.status).toBe(200);
      expect(await response?.text()).toContain('Home works');
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    it('should allow valid multi-element RFC 7239 forwarded header', async () => {
      const request = new Request('https://example.com/home', {
        headers: {
          'forwarded': 'proto=https;host=example.com, for=10.0.0.1',
        },
      });
      const response = await appEngine.handle(request);
      expect(response).not.toBeNull();
      expect(response?.status).toBe(200);
      expect(await response?.text()).toContain('Home works');
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    it('should return 400 when x-forwarded-host header is empty', async () => {
      for (const xForwardedHost of ['', ',example.com']) {
        consoleErrorSpy.calls.reset();
        const request = new Request('https://example.com/home', {
          headers: { 'x-forwarded-host': xForwardedHost },
        });
        const response = await appEngine.handle(request);
        expect(response).withContext(`x-forwarded-host: "${xForwardedHost}"`).not.toBeNull();
        expect(response?.status).withContext(`x-forwarded-host: "${xForwardedHost}"`).toBe(400);
        expect(consoleErrorSpy)
          .withContext(`x-forwarded-host: "${xForwardedHost}"`)
          .toHaveBeenCalled();
      }
    });

    it('should return 400 when host header contains a comma with wildcard allowedHosts', async () => {
      const wildcardEngine = new AngularAppEngine({ allowedHosts: ['*.example.com'] });
      const request = new Request('https://sub.example.com/home', {
        headers: { 'host': 'sub.example.com,.example.com/injected#' },
      });
      const response = await wildcardEngine.handle(request);
      expect(response).not.toBeNull();
      expect(response?.status).toBe(400);
      expect(consoleErrorSpy).toHaveBeenCalled();
    });

    it('should return 400 when request URL uses a non-HTTP scheme', async () => {
      const request = new Request('ftp://example.com/home');
      const response = await appEngine.handle(request);
      expect(response).not.toBeNull();
      expect(response?.status).toBe(400);
      expect(consoleErrorSpy).toHaveBeenCalled();
    });
  });

  describe('Disable host check', () => {
    let consoleErrorSpy: jasmine.Spy;

    beforeAll(() => {
      setAngularAppEngineManifest({
        allowedHosts: ['example.com'],
        entryPoints: {
          '': async () => {
            setAngularAppTestingManifest(
              [{ path: 'home', component: TestHomeComponent }],
              [{ path: '**', renderMode: RenderMode.Server }],
            );

            return {
              ɵgetOrCreateAngularServerApp: getOrCreateAngularServerApp,
              ɵdestroyAngularServerApp: destroyAngularServerApp,
            };
          },
        },
        basePath: '/',
        supportedLocales: { 'en-US': '' },
      });

      appEngine = new AngularAppEngine();

      AngularAppEngine.ɵdisableAllowedHostsCheck = true;
    });

    afterAll(() => {
      AngularAppEngine.ɵdisableAllowedHostsCheck = false;
    });

    beforeEach(() => {
      consoleErrorSpy = spyOn(console, 'error');
    });

    it('should allow requests to disallowed hosts', async () => {
      const request = new Request('https://evil.com/home');
      const response = await appEngine.handle(request);
      expect(response).toBeDefined();
      expect(response?.status).toBe(200);
      expect(await response?.text()).toContain('Home works');
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    it('should allow requests with disallowed host header', async () => {
      const request = new Request('https://example.com/home', {
        headers: { 'host': 'evil.com' },
      });
      const response = await appEngine.handle(request);
      expect(response).toBeDefined();
      expect(response?.status).toBe(200);
      expect(await response?.text()).toContain('Home works');
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    });
  });
});
