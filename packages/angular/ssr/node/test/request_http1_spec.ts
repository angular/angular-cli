/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { IncomingMessage, Server, ServerResponse, createServer, request } from 'node:http';
import { AddressInfo } from 'node:net';
import { createWebRequestFromNodeRequest } from '../src/request';

describe('createWebRequestFromNodeRequest (HTTP/1.1)', () => {
  let server: Server;
  let port: number;

  function extractNodeRequest(makeRequest: () => void): Promise<IncomingMessage> {
    const nodeRequest = getNodeRequest();
    makeRequest();

    return nodeRequest;
  }

  async function getNodeRequest(): Promise<IncomingMessage> {
    const { req, res } = await new Promise<{ req: IncomingMessage; res: ServerResponse }>(
      (resolve) => {
        server.once('request', (req, res) => resolve({ req, res }));
      },
    );

    res.end();

    return req;
  }

  beforeAll((done) => {
    server = createServer();
    server.listen(0, () => {
      port = (server.address() as AddressInfo).port;
      done();
    });
  });

  afterAll((done) => {
    server.close(done);
  });

  describe('GET handling', () => {
    it('should correctly handle a basic GET request', async () => {
      const nodeRequest = await extractNodeRequest(() => {
        request({
          host: 'localhost',
          port,
          path: '/basic-get',
          method: 'GET',
        }).end();
      });

      const webRequest = createWebRequestFromNodeRequest(nodeRequest);
      expect(webRequest.method).toBe('GET');
      expect(webRequest.url).toBe(`http://localhost:${port}/basic-get`);
    });

    it('should correctly handle GET request with query parameters', async () => {
      const nodeRequest = await extractNodeRequest(() => {
        request({
          host: 'localhost',
          port,
          path: '/search?query=hello&page=2',
          method: 'GET',
        }).end();
      });

      const webRequest = createWebRequestFromNodeRequest(nodeRequest);
      expect(webRequest.method).toBe('GET');
      expect(webRequest.url).toBe(`http://localhost:${port}/search?query=hello&page=2`);
    });

    it('should correctly handle GET request with custom headers', async () => {
      const nodeRequest = await extractNodeRequest(() => {
        request({
          hostname: 'localhost',
          port,
          path: '/with-headers',
          method: 'GET',
          headers: {
            'X-Custom-Header1': 'value1',
            'X-Custom-Header2': 'value2',
          },
        }).end();
      });

      const webRequest = createWebRequestFromNodeRequest(nodeRequest);
      expect(webRequest.method).toBe('GET');
      expect(webRequest.url).toBe(`http://localhost:${port}/with-headers`);
      expect(webRequest.headers.get('x-custom-header1')).toBe('value1');
      expect(webRequest.headers.get('x-custom-header2')).toBe('value2');
    });

    it('should correctly handle the referer header', async () => {
      const referer = 'http://test-referer-site.com/page';
      const nodeRequest = await extractNodeRequest(() => {
        request({
          hostname: 'localhost',
          port,
          path: '/with-referer',
          method: 'GET',
          headers: {
            referer,
          },
        }).end();
      });

      expect(nodeRequest.headers['referer']).toBe(referer);

      const webRequest = createWebRequestFromNodeRequest(nodeRequest);
      expect(webRequest.headers.get('referer')).toBe(referer);
      expect(webRequest.referrer).toBe(referer);
    });

    it('should handle an invalid referer header gracefully', async () => {
      const invalidReferer = '/invalid-referer';
      const nodeRequest = await extractNodeRequest(() => {
        request({
          hostname: 'localhost',
          port,
          path: '/with-invalid-referer',
          method: 'GET',
          headers: {
            referer: invalidReferer,
          },
        }).end();
      });

      expect(nodeRequest.headers['referer']).toBe(invalidReferer);

      const webRequest = createWebRequestFromNodeRequest(nodeRequest);
      expect(webRequest.headers.get('referer')).toBe(invalidReferer);
      expect(webRequest.referrer).toBe('about:client');
    });
  });

  describe('POST handling', () => {
    it('should handle POST request with JSON body and correct response', async () => {
      const postData = JSON.stringify({ message: 'Hello from POST' });
      const nodeRequest = await extractNodeRequest(() => {
        const clientRequest = request({
          hostname: 'localhost',
          port,
          path: '/post-json',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(postData),
          },
        });
        clientRequest.write(postData);
        clientRequest.end();
      });

      const webRequest = createWebRequestFromNodeRequest(nodeRequest);
      expect(webRequest.method).toBe('POST');
      expect(webRequest.url).toBe(`http://localhost:${port}/post-json`);
      expect(webRequest.headers.get('content-type')).toBe('application/json');
      expect(await webRequest.json()).toEqual({ message: 'Hello from POST' });
    });

    it('should handle POST request with empty text body', async () => {
      const postData = '';
      const nodeRequest = await extractNodeRequest(() => {
        const clientRequest = request({
          hostname: 'localhost',
          port,
          path: '/post-text',
          method: 'POST',
          headers: {
            'Content-Type': 'text/plain',
            'Content-Length': Buffer.byteLength(postData),
          },
        });
        clientRequest.write(postData);
        clientRequest.end();
      });

      const webRequest = createWebRequestFromNodeRequest(nodeRequest);
      expect(webRequest.method).toBe('POST');
      expect(webRequest.url).toBe(`http://localhost:${port}/post-text`);
      expect(webRequest.headers.get('content-type')).toBe('text/plain');
      expect(await webRequest.text()).toBe('');
    });
  });

  describe('abort handling', () => {
    it('should abort the web request signal when the node request is aborted', async () => {
      const nodeRequest = await extractNodeRequest(() => {
        request({
          hostname: 'localhost',
          port,
          path: '/abort',
          method: 'GET',
        }).end();
      });

      const webRequest = createWebRequestFromNodeRequest(nodeRequest);
      expect(webRequest.signal.aborted).toBeFalse();

      nodeRequest.emit('aborted');

      expect(webRequest.signal.aborted).toBeTrue();
    });

    it('should create an aborted web request signal when the node request is already aborted', async () => {
      const nodeRequest = await extractNodeRequest(() => {
        request({
          hostname: 'localhost',
          port,
          path: '/already-aborted',
          method: 'GET',
        }).end();
      });

      Object.defineProperty(nodeRequest, 'aborted', { get: () => true, configurable: true });

      const webRequest = createWebRequestFromNodeRequest(nodeRequest);
      expect(webRequest.signal.aborted).toBeTrue();

      delete (nodeRequest as { aborted?: boolean }).aborted;
    });
  });

  describe('proxy and header security handling', () => {
    it('should preserve quoted commas in legitimate Forwarded headers', async () => {
      const nodeRequest = await extractNodeRequest(() => {
        request({
          host: 'localhost',
          port,
          path: '/test',
          method: 'GET',
          headers: {
            Forwarded: 'by="a,b";host=good.com;proto=https',
          },
        }).end();
      });

      const webRequest = createWebRequestFromNodeRequest(nodeRequest, true);
      expect(webRequest.url).toBe('https://good.com/test');
    });

    it('should reject quoted-comma Forwarded payloads and proxy-appended Forwarded headers', async () => {
      const forwardedValues: Array<string | string[]> = [
        'proto=https://good.com/injected#;a="b,";proto=https',
        'host=good.com/injected#;a="b,";host=good.com',
        'host=good.com?smuggled=1#;a="b,";host=good.com',
        ['proto=https://good.com/injected#;a="b,"', 'host=good.com;proto=https'],
        ['host=good.com/injected#;a="b,"', 'host=good.com;proto=https'],
        ['host=good.com?smuggled=1#;a="b,"', 'host=good.com;proto=https'],
      ];

      for (const forwarded of forwardedValues) {
        const nodeRequest = await extractNodeRequest(() => {
          request({
            host: 'localhost',
            port,
            path: '/secret',
            method: 'GET',
            headers: {
              Forwarded: forwarded,
            },
          }).end();
        });

        expect(() => createWebRequestFromNodeRequest(nodeRequest, true))
          .withContext(`Forwarded: ${JSON.stringify(forwarded)}`)
          .toThrowError();
      }
    });

    it('should reject empty X-Forwarded-Host and Forwarded host headers on path-like hostnames', async () => {
      const headerCases: Array<Record<string, string>> = [
        { 'X-Forwarded-Host': '' },
        { 'X-Forwarded-Host': ',foo' },
        { Forwarded: 'host=' },
        { Forwarded: 'host=""' },
      ];

      for (const headers of headerCases) {
        const nodeRequest = await extractNodeRequest(() => {
          request({
            host: 'localhost',
            port,
            path: '/good.com/admin',
            method: 'GET',
            headers,
          }).end();
        });

        expect(() => createWebRequestFromNodeRequest(nodeRequest, true))
          .withContext(JSON.stringify(headers))
          .toThrowError();
      }
    });

    it('should reject comma-injected Host headers', async () => {
      const nodeRequest = await extractNodeRequest(() => {
        request({
          host: 'localhost',
          port,
          path: '/test',
          method: 'GET',
          headers: {
            Host: 'sub.good.com,.good.com/injected#',
          },
        }).end();
      });

      expect(() => createWebRequestFromNodeRequest(nodeRequest)).toThrowError(
        'Invalid request origin.',
      );
    });

    it('should reject non-HTTP schemes and userinfo in proxy headers', async () => {
      const headerCases: Array<Record<string, string>> = [
        { 'X-Forwarded-Proto': 'ftp' },
        { 'X-Forwarded-Proto': 'javascript' },
        { 'X-Forwarded-Host': 'user:pass@good.com' },
      ];

      for (const headers of headerCases) {
        const nodeRequest = await extractNodeRequest(() => {
          request({
            host: 'localhost',
            port,
            path: '/test',
            method: 'GET',
            headers,
          }).end();
        });

        expect(() => createWebRequestFromNodeRequest(nodeRequest, true))
          .withContext(JSON.stringify(headers))
          .toThrowError();
      }
    });

    it('should treat protocol-relative paths as pathnames and support IPv6 hosts', async () => {
      const protocolRelativeReq = await extractNodeRequest(() => {
        request({
          host: 'localhost',
          port,
          path: '//evil.com/test',
          method: 'GET',
        }).end();
      });

      const protocolRelativeWebReq = createWebRequestFromNodeRequest(protocolRelativeReq);
      expect(protocolRelativeWebReq.url).toBe(`http://localhost:${port}//evil.com/test`);

      const ipv6Req = await extractNodeRequest(() => {
        request({
          host: 'localhost',
          port,
          path: '/test',
          method: 'GET',
          headers: {
            Host: '[::1]:4200',
          },
        }).end();
      });

      const ipv6WebReq = createWebRequestFromNodeRequest(ipv6Req);
      expect(ipv6WebReq.url).toBe('http://[::1]:4200/test');
    });
  });
});
