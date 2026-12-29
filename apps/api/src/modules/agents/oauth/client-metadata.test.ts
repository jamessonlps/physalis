import type { LookupAddress } from 'node:dns';
import { EventEmitter } from 'node:events';
import { request as httpsRequest } from 'node:https';
import type { RequestOptions } from 'node:http';
import { createServer, type LookupFunction } from 'node:net';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClientMetadataFetcher, publicOnlyLookup, type ClientMetadataFetchDeps, type MetadataResponse } from './client-metadata.ts';

const URL_TEXT = 'https://client.example.com/oauth/metadata.json';
const DOCUMENT = { client_id: URL_TEXT, client_name: 'App', redirect_uris: ['http://127.0.0.1/callback'] };

class FakeRequest extends EventEmitter {
  ended = false;
  destroyed = false;
  end() {
    this.ended = true;
  }
  destroy() {
    this.destroyed = true;
    this.emit('error', new Error('destroyed'));
  }
}

function response(status: number, headers: Record<string, string> = {}): MetadataResponse & PassThrough {
  return Object.assign(new PassThrough(), { statusCode: status, headers });
}

function fakeHttps(answer: (reply: (response: MetadataResponse) => void, request: FakeRequest) => void) {
  const calls: { url: URL; options: RequestOptions }[] = [];
  const request: ClientMetadataFetchDeps['request'] = (url, options, callback) => {
    calls.push({ url, options });
    const fake = new FakeRequest();
    queueMicrotask(() => {
      answer(callback, fake);
    });
    return fake;
  };
  const lookup: ClientMetadataFetchDeps['lookup'] = (_hostname, _options, callback) => {
    callback(null, [{ address: '93.184.216.34', family: 4 }]);
  };
  return { request, lookup, calls };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('[api:oauth-metadata] reading a client metadata document', () => {
  it('[api:oauth-metadata] a JSON document of 200 comes with its Cache-Control; the request is a GET over https with the public-only lookup', async () => {
    const https = fakeHttps((reply) => {
      const body = response(200, { 'cache-control': 'max-age=60' });
      reply(body);
      body.end(JSON.stringify(DOCUMENT));
    });
    const fetcher = createClientMetadataFetcher(https);

    expect(await fetcher.fetch(URL_TEXT)).toEqual({ ok: true, document: DOCUMENT, cacheControl: 'max-age=60' });
    expect(https.calls[0]?.url.href).toBe(URL_TEXT);
    expect(https.calls[0]?.options).toMatchObject({ method: 'GET', headers: { Accept: 'application/json' } });
    expect(typeof https.calls[0]?.options.lookup).toBe('function');
  });

  it('[api:oauth-metadata] without Cache-Control the document still comes, with null', async () => {
    const https = fakeHttps((reply) => {
      const body = response(200);
      reply(body);
      body.end(JSON.stringify(DOCUMENT));
    });
    expect(await createClientMetadataFetcher(https).fetch(URL_TEXT)).toEqual({ ok: true, document: DOCUMENT, cacheControl: null });
  });

  it('[api:oauth-metadata] a URL that is not https, a redirect, an error status, a body that is not JSON, over 5 KiB, a broken stream or a failed request all fail the same way', async () => {
    const failed = { ok: false };
    const nothing = fakeHttps(() => undefined);
    expect(await createClientMetadataFetcher(nothing).fetch('http://client.example.com/metadata.json')).toEqual(failed);
    expect(nothing.calls).toEqual([]);

    const redirect = fakeHttps((reply, request) => {
      reply(response(302, { location: 'https://elsewhere.example/x.json' }));
      expect(request.destroyed).toBe(true);
    });
    expect(await createClientMetadataFetcher(redirect).fetch(URL_TEXT)).toEqual(failed);

    const notJson = fakeHttps((reply) => {
      const body = response(200);
      reply(body);
      body.end('<html>');
    });
    expect(await createClientMetadataFetcher(notJson).fetch(URL_TEXT)).toEqual(failed);

    let destroyed = false;
    const tooLarge = fakeHttps((reply, request) => {
      const body = response(200);
      reply(body);
      body.write(Buffer.alloc(4 * 1024, 'a'));
      body.write(Buffer.alloc(2 * 1024, 'a'));
      body.end(Buffer.alloc(16, 'a'));
      destroyed = request.destroyed;
    });
    expect(await createClientMetadataFetcher(tooLarge).fetch(URL_TEXT)).toEqual(failed);
    expect(destroyed).toBe(true);

    const broken = fakeHttps((reply) => {
      const body = response(200);
      reply(body);
      body.destroy(new Error('reset'));
    });
    expect(await createClientMetadataFetcher(broken).fetch(URL_TEXT)).toEqual(failed);

    const refused = fakeHttps((_reply, request) => {
      request.emit('error', new Error('ECONNREFUSED'));
    });
    expect(await createClientMetadataFetcher(refused).fetch(URL_TEXT)).toEqual(failed);
  });

  it('[api:oauth-metadata] a server that does not answer in 5 seconds fails and the request is stopped', async () => {
    vi.useFakeTimers();
    let pending: FakeRequest | null = null;
    const silent = fakeHttps((_reply, request) => {
      pending = request;
    });
    const result = createClientMetadataFetcher(silent).fetch(URL_TEXT);
    await vi.advanceTimersByTimeAsync(5000);

    expect(await result).toEqual({ ok: false });
    expect(pending).toMatchObject({ destroyed: true, ended: true });
  });
});

describe('[api:oauth-metadata] a client_id with an IP address as its host', () => {
  it('[api:oauth-metadata] is refused before any connection, with the real https.request (which skips the lookup for an IP address)', async () => {
    const server = createServer((socket) => {
      socket.destroy();
    });
    let connections = 0;
    server.on('connection', () => {
      connections += 1;
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    try {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? String(address.port) : '0';
      let lookups = 0;
      const lookup: ClientMetadataFetchDeps['lookup'] = (_hostname, _options, callback) => {
        lookups += 1;
        callback(null, [{ address: '93.184.216.34', family: 4 }]);
      };
      const requests: string[] = [];
      const request: ClientMetadataFetchDeps['request'] = (url, options, callback) => {
        requests.push(url.href);
        return httpsRequest(url, options, callback);
      };
      const fetcher = createClientMetadataFetcher({ lookup, request });
      for (const clientId of [`https://127.0.0.1:${port}/x`, `https://[::1]:${port}/x`, 'https://10.0.0.1/x', 'https://169.254.169.254/x', `https://2130706433:${port}/x`]) {
        expect({ clientId, result: await fetcher.fetch(clientId) }).toEqual({ clientId, result: { ok: false } });
      }
      expect({ requests, lookups, connections }).toEqual({ requests: [], lookups: 0, connections: 0 });
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    }
  });
});

describe('[api:oauth-metadata] the public-only lookup', () => {
  function lookupWith(addresses: LookupAddress[], error: NodeJS.ErrnoException | null = null): LookupFunction {
    return publicOnlyLookup((_hostname, _options, callback) => {
      callback(error, addresses);
    });
  }

  function resolve(lookup: LookupFunction, all: boolean) {
    return new Promise<{ error: Error | null; address: string | LookupAddress[]; family: number | undefined }>((done) => {
      lookup('client.example.com', { all }, (error, address, family) => {
        done({ error, address, family });
      });
    });
  }

  it('[api:oauth-metadata] public addresses pass, one or all as the connection asks', async () => {
    const addresses = [
      { address: '93.184.216.34', family: 4 },
      { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
    ];
    expect(await resolve(lookupWith(addresses), false)).toEqual({ error: null, address: '93.184.216.34', family: 4 });
    expect(await resolve(lookupWith(addresses), true)).toEqual({ error: null, address: addresses, family: undefined });
  });

  it('[api:oauth-metadata] a name with any private, loopback or link-local address, no address or a resolution error is refused', async () => {
    for (const addresses of [[{ address: '10.0.0.5', family: 4 }], [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }], [{ address: 'fe80::1', family: 6 }], []]) {
      const { error } = await resolve(lookupWith(addresses), false);
      expect(error?.message).toBe('address_not_public');
    }
    const failure = Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
    expect((await resolve(lookupWith([], failure), true)).error).toBe(failure);
  });
});
