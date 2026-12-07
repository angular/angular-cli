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

import { ɵdestroyAngularServerApp, ɵsetAngularAppEngineManifest } from '@angular/ssr';
import { AngularNodeAppEngine } from '@angular/ssr/node';
import { type OutgoingHttpHeaders, type Server, createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';

describe('AngularNodeAppEngine', () => {
  let server: Server;
  let port: number;
  let serverAppHandleSpy: jasmine.Spy<(req: Request) => Promise<Response | null>>;

  async function handleHttpRequest(
    engine: AngularNodeAppEngine,
    path: string,
    headers: OutgoingHttpHeaders | readonly string[],
  ): Promise<Response | null> {
    const responsePromise = new Promise<Response | null>((resolve, reject) => {
      server.once('request', (req, res) => {
        engine
          .handle(req)
          .then((response) => {
            res.statusCode = response?.status ?? 404;
            res.end();
            resolve(response);
          })
          .catch((error) => {
            res.statusCode = 500;
            res.end();
            reject(error);
          });
      });
    });

    const clientPromise = new Promise<void>((resolve, reject) => {
      const clientRequest = request(
        {
          host: '127.0.0.1',
          port,
          path,
          method: 'GET',
          headers,
          agent: false,
        },
        (res) => {
          res.resume();
          res.on('end', resolve);
          res.on('error', reject);
        },
      );
      clientRequest.on('error', reject);
      clientRequest.end();
    });

    const [response] = await Promise.all([responsePromise, clientPromise]);

    return response;
  }

  beforeAll((done) => {
    serverAppHandleSpy = jasmine
      .createSpy<(req: Request) => Promise<Response | null>>('serverApp.handle')
      .and.callFake(async (req: Request) => {
        const url = new URL(req.url);
        if (url.pathname === '/injected') {
          return new Response('INJECTED ROUTE', { status: 200 });
        }

        if (url.pathname === '/home') {
          return new Response(`Rendered ${url.href}`, { status: 200 });
        }

        return null;
      });

    ɵsetAngularAppEngineManifest({
      allowedHosts: ['good.com'],
      basePath: '/',
      supportedLocales: { 'en-US': '' },
      entryPoints: {
        '': async () => ({
          ɵgetOrCreateAngularServerApp: () => ({
            handle: serverAppHandleSpy,
          }),
          ɵdestroyAngularServerApp: () => {},
        }),
      },
    });

    server = createServer();
    server.listen(0, '127.0.0.1', () => {
      port = (server.address() as AddressInfo).port;
      done();
    });
  });

  beforeEach(() => {
    spyOn(console, 'error');
    serverAppHandleSpy.calls.reset();
  });

  afterAll((done) => {
    ɵdestroyAngularServerApp();
    ɵsetAngularAppEngineManifest(
      undefined as unknown as Parameters<typeof ɵsetAngularAppEngineManifest>[0],
    );
    server.close(done);
  });

  describe('handle security regression tests', () => {
    it('should return 400 for Forwarded proto smuggling with trustProxyHeaders: ["forwarded"]', async () => {
      const engine = new AngularNodeAppEngine({
        allowedHosts: ['good.com'],
        trustProxyHeaders: ['forwarded'],
      });
      const response = await handleHttpRequest(engine, '/home', {
        'host': 'good.com',
        'forwarded': 'proto=https://good.com/injected#;a="b,";proto=https',
      });

      expect(response).not.toBeNull();
      expect(response?.status).toBe(400);
      expect(await response?.text()).not.toContain('INJECTED ROUTE');
      expect(serverAppHandleSpy).not.toHaveBeenCalled();
    });

    it('should return 400 for Forwarded proto smuggling with trustProxyHeaders: true', async () => {
      const engine = new AngularNodeAppEngine({
        allowedHosts: ['good.com'],
        trustProxyHeaders: true,
      });
      const response = await handleHttpRequest(engine, '/home', {
        'host': 'good.com',
        'forwarded': 'proto=https://good.com/injected#;a="b,";proto=https',
      });

      expect(response).not.toBeNull();
      expect(response?.status).toBe(400);
      expect(await response?.text()).not.toContain('INJECTED ROUTE');
      expect(serverAppHandleSpy).not.toHaveBeenCalled();
    });

    it('should return 400 for proxy-appended Forwarded header lines with smuggling payload', async () => {
      const engine = new AngularNodeAppEngine({
        allowedHosts: ['good.com'],
        trustProxyHeaders: ['forwarded'],
      });
      const response = await handleHttpRequest(engine, '/home', [
        'Host',
        'good.com',
        'Forwarded',
        'proto=https://good.com/injected#;a="b,";proto=https',
        'Forwarded',
        'for=1.2.3.4;proto=https;host=good.com',
      ]);

      expect(response).not.toBeNull();
      expect(response?.status).toBe(400);
      expect(await response?.text()).not.toContain('INJECTED ROUTE');
      expect(serverAppHandleSpy).not.toHaveBeenCalled();
    });

    it('should return 400 when unclosed quote spans into proxy-appended Forwarded header line', async () => {
      const engine = new AngularNodeAppEngine({
        allowedHosts: ['good.com'],
        trustProxyHeaders: ['forwarded'],
      });
      const response = await handleHttpRequest(engine, '/home', [
        'Host',
        'good.com',
        'Forwarded',
        'proto=https://good.com/injected#;a="b',
        'Forwarded',
        'for="1.2.3.4";proto=https;host=good.com',
      ]);

      expect(response).not.toBeNull();
      expect(response?.status).toBe(400);
      expect(await response?.text()).not.toContain('INJECTED ROUTE');
      expect(serverAppHandleSpy).not.toHaveBeenCalled();
    });

    it('should return 400 for Forwarded host smuggling', async () => {
      const engine = new AngularNodeAppEngine({
        allowedHosts: ['good.com'],
        trustProxyHeaders: ['forwarded'],
      });
      const response = await handleHttpRequest(engine, '/home', {
        'host': 'good.com',
        'forwarded': 'host=good.com/injected#;a="b,";host=good.com',
      });

      expect(response).not.toBeNull();
      expect(response?.status).toBe(400);
      expect(await response?.text()).not.toContain('INJECTED ROUTE');
      expect(serverAppHandleSpy).not.toHaveBeenCalled();
    });

    it('should return 400 for Forwarded query-string smuggling', async () => {
      const engine = new AngularNodeAppEngine({
        allowedHosts: ['good.com'],
        trustProxyHeaders: ['forwarded'],
      });
      const response = await handleHttpRequest(engine, '/home', {
        'host': 'good.com',
        'forwarded': 'proto=https://good.com/injected?x=;a="b,";proto=https',
      });

      expect(response).not.toBeNull();
      expect(response?.status).toBe(400);
      expect(await response?.text()).not.toContain('INJECTED ROUTE');
      expect(serverAppHandleSpy).not.toHaveBeenCalled();
    });

    it('should return 400 for empty X-Forwarded-Host header values', async () => {
      const engine = new AngularNodeAppEngine({
        allowedHosts: ['good.com'],
        trustProxyHeaders: ['x-forwarded-host'],
      });

      for (const xForwardedHost of ['', ',foo']) {
        serverAppHandleSpy.calls.reset();
        const response = await handleHttpRequest(engine, '/good.com/injected', {
          'host': 'good.com',
          'x-forwarded-host': xForwardedHost,
        });

        expect(response).withContext(`x-forwarded-host: "${xForwardedHost}"`).not.toBeNull();
        expect(response?.status).withContext(`x-forwarded-host: "${xForwardedHost}"`).toBe(400);
        expect(await response?.text())
          .withContext(`x-forwarded-host: "${xForwardedHost}"`)
          .not.toContain('INJECTED ROUTE');
        expect(serverAppHandleSpy)
          .withContext(`x-forwarded-host: "${xForwardedHost}"`)
          .not.toHaveBeenCalled();
      }
    });

    it('should return 400 for comma in Host header with wildcard allowedHosts', async () => {
      const engine = new AngularNodeAppEngine({
        allowedHosts: ['*.good.com'],
      });
      const response = await handleHttpRequest(engine, '/home', {
        'host': 'sub.good.com,.good.com/injected#',
      });

      expect(response).not.toBeNull();
      expect(response?.status).toBe(400);
      expect(await response?.text()).not.toContain('INJECTED ROUTE');
      expect(serverAppHandleSpy).not.toHaveBeenCalled();
    });

    it('should return 400 cleanly for userinfo smuggling in Host header', async () => {
      const engine = new AngularNodeAppEngine({
        allowedHosts: ['good.com'],
      });
      const response = await handleHttpRequest(engine, '/home', {
        'host': 'user:pass@good.com',
      });

      expect(response).not.toBeNull();
      expect(response?.status).toBe(400);
      expect(serverAppHandleSpy).not.toHaveBeenCalled();
    });

    it('should return 400 cleanly for userinfo smuggling in X-Forwarded-Host header', async () => {
      const engine = new AngularNodeAppEngine({
        allowedHosts: ['good.com'],
        trustProxyHeaders: ['x-forwarded-host'],
      });
      const response = await handleHttpRequest(engine, '/home', {
        'host': 'good.com',
        'x-forwarded-host': 'user:pass@good.com',
      });

      expect(response).not.toBeNull();
      expect(response?.status).toBe(400);
      expect(serverAppHandleSpy).not.toHaveBeenCalled();
    });

    it('should return 400 cleanly for malformed Forwarded header', async () => {
      const engine = new AngularNodeAppEngine({
        allowedHosts: ['good.com'],
        trustProxyHeaders: ['forwarded'],
      });
      const response = await handleHttpRequest(engine, '/home', {
        'host': 'good.com',
        'forwarded': 'host="good.com',
      });

      expect(response).not.toBeNull();
      expect(response?.status).toBe(400);
      expect(serverAppHandleSpy).not.toHaveBeenCalled();
    });

    it('should return 400 cleanly for invalid X-Forwarded-Port header', async () => {
      const engine = new AngularNodeAppEngine({
        allowedHosts: ['good.com'],
        trustProxyHeaders: ['x-forwarded-port'],
      });

      for (const portValue of ['abc', '80/injected#']) {
        serverAppHandleSpy.calls.reset();
        const response = await handleHttpRequest(engine, '/home', {
          'host': 'good.com',
          'x-forwarded-port': portValue,
        });

        expect(response).withContext(`x-forwarded-port: "${portValue}"`).not.toBeNull();
        expect(response?.status).withContext(`x-forwarded-port: "${portValue}"`).toBe(400);
        expect(serverAppHandleSpy)
          .withContext(`x-forwarded-port: "${portValue}"`)
          .not.toHaveBeenCalled();
      }
    });

    it('should allow legitimate RFC 7239 Forwarded header with quoted comma', async () => {
      const engine = new AngularNodeAppEngine({
        allowedHosts: ['good.com', 'backend.good.com'],
        trustProxyHeaders: ['forwarded'],
      });
      const response = await handleHttpRequest(engine, '/home', {
        'host': 'backend.good.com',
        'forwarded': 'by="a,b";host=good.com;proto=https',
      });

      expect(response).not.toBeNull();
      expect(response?.status).toBe(200);
      expect(await response?.text()).toBe('Rendered https://good.com/home');
      expect(serverAppHandleSpy).toHaveBeenCalledTimes(1);
    });
  });
});
