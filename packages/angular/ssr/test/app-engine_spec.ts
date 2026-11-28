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

import { Component, REQUEST, inject } from '@angular/core';
import { destroyAngularServerApp, getOrCreateAngularServerApp } from '../src/app';
import { AngularAppEngine } from '../src/app-engine';
import { EntryPointExports, setAngularAppEngineManifest } from '../src/manifest';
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

  describe('Excluded path prefixes', () => {
    beforeAll(() => {
      @Component({
        selector: 'app-page',
        template: `Page works`,
      })
      class PageComponent {}

      @Component({
        selector: 'app-not-found',
        template: `Not found`,
      })
      class NotFoundComponent {}

      setAngularAppEngineManifest({
        allowedHosts: ['example.com'],
        entryPoints: {
          '': async () => {
            setAngularAppTestingManifest(
              [
                { path: 'home', component: PageComponent },
                { path: '**', component: NotFoundComponent },
              ],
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

      appEngine = new AngularAppEngine({ excludedPathPrefixes: ['/api', '/auth/'] });
    });

    it('should return null for a path below an excluded prefix that a catch-all route matches', async () => {
      for (const path of [
        '/api',
        '/api/',
        '/api/config?x=1',
        '/%61pi/config',
        '/api/%E0',
        '/auth',
        '/auth/me',
      ]) {
        const response = await appEngine.handle(new Request(`https://example.com${path}`));
        expect(response).withContext(path).toBeNull();
      }
    });

    it('should render a path that does not start with an excluded prefix', async () => {
      for (const path of ['/apiary', '/auth-me', '/docs/api', '/docs/api/x']) {
        const response = await appEngine.handle(new Request(`https://example.com${path}`));
        expect(await response?.text())
          .withContext(path)
          .toContain('Not found');
      }
    });

    it('should render other paths', async () => {
      const response = await appEngine.handle(new Request('https://example.com/home'));
      expect(await response?.text()).toContain('Page works');
    });

    it('should validate the host before it excludes a path', async () => {
      spyOn(console, 'error');
      const response = await appEngine.handle(new Request('https://evil.com/api/config'));
      expect(response?.status).toBe(400);
    });

    it('should not accept a value that is not a path below the root', () => {
      for (const prefix of ['api', '/', '//api', '/api?x=1', '/api#x']) {
        expect(() => new AngularAppEngine({ excludedPathPrefixes: [prefix] }))
          .withContext(prefix)
          .toThrowError(/must be a path/);
      }
    });

    it('should compare paths however a client encodes them', async () => {
      for (const [excluded, path] of [
        ['/datos/año', '/datos/a%C3%B1o/config'],
        ['/datos/a%C3%B1o', '/datos/año/config'],
        ['/datos/a%c3%b1o', '/datos/a%C3%B1o/config'],
        // A client that escapes characters that the URL parser leaves as they are.
        ["/it's", '/it%27s/config'],
      ]) {
        const engine = new AngularAppEngine({ excludedPathPrefixes: [excluded] });
        const response = await engine.handle(new Request(`https://example.com${path}`));
        expect(response).withContext(`${excluded} ${path}`).toBeNull();
      }
    });
  });

  describe('Excluded path prefixes below the base href', () => {
    /** Sets up an application whose catch-all route renders every path below its base href. */
    function setUp(basePath: string, supportedLocales: Record<string, string>): void {
      @Component({
        selector: 'app-any',
        template: `Any page`,
      })
      class AnyComponent {}

      const entryPoints: Record<string, () => Promise<EntryPointExports>> = {};
      for (const subPath of Object.values(supportedLocales)) {
        entryPoints[subPath] = async () => {
          setAngularAppTestingManifest(
            [{ path: '**', component: AnyComponent }],
            [{ path: '**', renderMode: RenderMode.Server }],
            [basePath.replace(/\/$/, ''), subPath, ''].join('/').replace(/\/+/g, '/'),
          );

          return {
            ɵgetOrCreateAngularServerApp: getOrCreateAngularServerApp,
            ɵdestroyAngularServerApp: destroyAngularServerApp,
          };
        };
      }

      setAngularAppEngineManifest({
        allowedHosts: ['example.com'],
        entryPoints,
        basePath,
        supportedLocales,
      });
    }

    afterEach(() => {
      destroyAngularServerApp();
    });

    it('should exclude a prefix of the path within the application under a base href', async () => {
      setUp('/b', { 'en-US': '' });
      for (const prefix of ['/api', '/b/api']) {
        const engine = new AngularAppEngine({ excludedPathPrefixes: [prefix] });
        const excluded = await engine.handle(new Request('https://example.com/b/api/config'));
        expect(excluded).withContext(prefix).toBeNull();

        const rendered = await engine.handle(new Request('https://example.com/b/apiary'));
        expect(await rendered?.text())
          .withContext(prefix)
          .toContain('Any page');
      }
    });

    it('should exclude a prefix of the path within a localized application', async () => {
      setUp('/', { 'en': 'en', 'es': 'es' });
      const engine = new AngularAppEngine({ excludedPathPrefixes: ['/api'] });
      for (const path of ['/en/api/config', '/es/api', '/api/config']) {
        const response = await engine.handle(new Request(`https://example.com${path}`));
        expect(response).withContext(path).toBeNull();
      }

      const rendered = await engine.handle(new Request('https://example.com/en/home'));
      expect(await rendered?.text()).toContain('Any page');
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
