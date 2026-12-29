import { MeResponse } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';

import { backoffMs, createApiClient, NO_CONTENT, type ApiClientOptions } from './client';
import { ApiError } from './errors';

const TRACE = '0af7651916cd43dd8448eb211c80319c';
const USER_ID = '0b7a3f1e-3c1d-4f7a-9a52-1c2d3e4f5a6b';
const WORKSPACE_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const ME = {
  user: { id: USER_ID, email: 'dev@physalis.local', timezone: 'America/Sao_Paulo', locale: 'en' },
  workspaces: [{ id: WORKSPACE_ID, name: 'Personal', role: 'owner', actor: { id: '3d1f2a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5b', name: 'John Doe' } }],
};

interface Call {
  url: string;
  method: string;
  headers: Headers;
  credentials: RequestCredentials | undefined;
  body: string | null;
}

function fakeFetch(...replies: (Response | Error)[]) {
  const calls: Call[] = [];
  const fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    calls.push({
      url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      credentials: init?.credentials,
      body: typeof init?.body === 'string' ? init.body : null,
    });
    const reply = replies.shift();
    if (reply === undefined) throw new Error('request beyond what was expected');
    return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
  };
  return { fetch, calls };
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

function client(fetch: NonNullable<ApiClientOptions['fetch']>, extra: Omit<ApiClientOptions, 'fetch'> = {}) {
  const waits: number[] = [];
  const keys = ['key-1', 'key-2', 'key-3'];
  const api = createApiClient({
    fetch,
    createKey: () => keys.shift() ?? 'spare-key',
    wait: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
    ...extra,
  });
  return { api, waits };
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('the promise did not fail');
}

describe('API client', () => {
  it('[web:api-client] reads from /api with the same-origin cookie, asks for JSON and returns the data validated by the schema', async () => {
    const { fetch, calls } = fakeFetch(json(200, ME));
    const { api } = client(fetch);

    const me = await api.read({ path: '/me', schema: MeResponse });

    expect(me.workspaces[0]?.name).toBe('Personal');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('/api/me');
    expect(calls[0]?.method).toBe('GET');
    expect(calls[0]?.credentials).toBe('same-origin');
    expect(calls[0]?.headers.get('Accept')).toBe('application/json');
    expect(calls[0]?.headers.has('Idempotency-Key')).toBe(false);
    expect(calls[0]?.body).toBeNull();
  });

  it('[web:api-client] writes with JSON in the body and one Idempotency-Key per request', async () => {
    const { fetch, calls } = fakeFetch(json(200, ME), json(200, ME));
    const { api } = client(fetch);

    await api.write({ method: 'POST', path: '/auth/login', body: { email: 'dev@physalis.local', password: 'x' }, schema: MeResponse });
    await api.write({ method: 'POST', path: '/auth/login', body: { email: 'dev@physalis.local', password: 'y' }, schema: MeResponse });

    expect(calls.map((call) => call.url)).toEqual(['/api/auth/login', '/api/auth/login']);
    expect(calls[0]?.headers.get('Content-Type')).toBe('application/json');
    expect(calls[0]?.credentials).toBe('same-origin');
    expect(JSON.parse(calls[0]?.body ?? '')).toEqual({ email: 'dev@physalis.local', password: 'x' });
    expect(calls.map((call) => call.headers.get('Idempotency-Key'))).toEqual(['key-1', 'key-2']);
  });

  it('[web:api-client] retries the write with the same Idempotency-Key when the API does not respond, until it succeeds', async () => {
    const { fetch, calls } = fakeFetch(
      new TypeError('fetch failed'),
      json(503, { error: { code: 'internal', message: 'Out of service.', traceId: TRACE } }),
      json(200, ME),
    );
    const { api, waits } = client(fetch);

    const me = await api.write({ method: 'PATCH', path: '/workspaces/w/tasks/t', body: { expectedRevision: 3 }, schema: MeResponse });

    expect(me.user.email).toBe('dev@physalis.local');
    expect(calls).toHaveLength(3);
    expect(new Set(calls.map((call) => call.headers.get('Idempotency-Key')))).toEqual(new Set(['key-1']));
    expect(new Set(calls.map((call) => call.body))).toEqual(new Set([JSON.stringify({ expectedRevision: 3 })]));
    expect(waits).toEqual([backoffMs(2), backoffMs(3)]);
    expect(waits).toEqual([300, 900]);
  });

  it('[web:api-client] gives up after the last attempt and returns the API’s error, still with the same key', async () => {
    const { fetch, calls } = fakeFetch(new TypeError('fetch failed'), new TypeError('fetch failed'));
    const logged: { method: string; kind: string }[] = [];
    const { api } = client(fetch, {
      maxWriteAttempts: 2,
      onError: (error, request) => {
        logged.push({ method: request.method, kind: error.kind });
      },
    });

    const error = await rejectionOf(api.write({ method: 'DELETE', path: '/workspaces/w/connections/t', schema: NO_CONTENT }));

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'unavailable', status: null });
    expect(calls.map((call) => call.headers.get('Idempotency-Key'))).toEqual(['key-1', 'key-1']);
    expect(calls[0]?.headers.has('Content-Type')).toBe(false);
    expect(logged).toEqual([{ method: 'DELETE', kind: 'unavailable' }]);
  });

  it('[web:api-client] `maxAttempts` of the request applies in place of the client’s default: a single attempt, no wait, even with the network down', async () => {
    const { fetch, calls } = fakeFetch(new TypeError('fetch failed'), new TypeError('fetch failed'), new TypeError('fetch failed'));
    const { api, waits } = client(fetch);

    const error = await rejectionOf(api.write({ method: 'POST', path: '/workspaces/w/tasks/t/ai/description', schema: NO_CONTENT, maxAttempts: 1 }));

    expect(error).toMatchObject({ kind: 'unavailable' });
    expect(calls).toHaveLength(1);
    expect(waits).toEqual([]);
  });

  it('[web:api-client] does not retry a write refused by the API (409, 422): the refusal does not change on a new attempt', async () => {
    const { fetch, calls } = fakeFetch(
      json(409, { error: { code: 'conflict', message: 'Conflict.', traceId: TRACE, details: { reason: 'revision' } } }),
    );
    const { api, waits } = client(fetch);

    const error = await rejectionOf(api.write({ method: 'PATCH', path: '/workspaces/w/tasks/t', body: {}, schema: MeResponse }));

    expect(error).toMatchObject({ kind: 'conflict', reason: 'revision' });
    expect(calls).toHaveLength(1);
    expect(waits).toEqual([]);
  });

  it('[web:api-client] uses the key given by the caller, to repeat a request the screen had already made', async () => {
    const { fetch, calls } = fakeFetch(json(200, ME));
    const { api } = client(fetch);

    await api.write({ method: 'POST', path: '/workspaces/w/tasks', body: { title: 'x' }, schema: MeResponse, idempotencyKey: 'screen-key' });

    expect(calls[0]?.headers.get('Idempotency-Key')).toBe('screen-key');
  });

  it('[web:api-client] a 2xx response outside the schema becomes an invalid-response error with the traceId, and the data does not reach the screen', async () => {
    const { fetch } = fakeFetch(json(200, { user: { id: 'not a uuid' }, workspaces: [] }, { 'X-Trace-Id': TRACE }));
    const { api } = client(fetch);

    const error = await rejectionOf(api.read({ path: '/me', schema: MeResponse }));

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'invalid-response', status: 200, traceId: TRACE });
  });

  it('[web:api-client] a 2xx body that is not even JSON is also invalid-response', async () => {
    const { fetch } = fakeFetch(new Response('<html>proxy</html>', { status: 200 }));
    const { api } = client(fetch);

    const error = await rejectionOf(api.read({ path: '/me', schema: MeResponse }));

    expect(error).toMatchObject({ kind: 'invalid-response', status: 200, traceId: null });
  });

  it('[web:api-client] 204 without a body passes through the empty-response schema; a body where there should be none is invalid-response', async () => {
    const { fetch } = fakeFetch(new Response(null, { status: 204 }), json(200, { status: 'ok' }));
    const { api } = client(fetch);

    await expect(api.write({ method: 'POST', path: '/auth/logout', schema: NO_CONTENT })).resolves.toBeUndefined();
    await expect(api.write({ method: 'POST', path: '/auth/logout', schema: NO_CONTENT })).rejects.toMatchObject({
      kind: 'invalid-response',
    });
  });

  it('[web:api-client] builds the query: leaves out empty values, repeats the name for lists and encodes the text', async () => {
    const { fetch, calls } = fakeFetch(json(200, ME), json(200, ME));
    const { api } = client(fetch);

    await api.read({
      path: '/workspaces/w/lists/l/tasks',
      query: { sort: 'due', priority: ['urgent', 'none'], showClosed: false, limit: 50, q: 'café & bread', cursor: null, assignee: undefined },
      schema: MeResponse,
    });
    await api.read({ path: '/me', query: { cursor: undefined }, schema: MeResponse });

    expect(calls[0]?.url).toBe('/api/workspaces/w/lists/l/tasks?sort=due&priority=urgent&priority=none&showClosed=false&limit=50&q=caf%C3%A9+%26+bread');
    expect(calls[1]?.url).toBe('/api/me');
  });

  it('[web:api-client] sends the traceparent when a trace is open, and nothing when there is none', async () => {
    const traceparent = `00-${TRACE}-b7ad6b7169203331-01`;
    const withTrace = fakeFetch(json(200, ME));
    const withoutTrace = fakeFetch(json(200, ME));

    await client(withTrace.fetch, { traceparent: () => traceparent }).api.read({ path: '/me', schema: MeResponse });
    await client(withoutTrace.fetch, { traceparent: () => null }).api.read({ path: '/me', schema: MeResponse });

    expect(withTrace.calls[0]?.headers.get('traceparent')).toBe(traceparent);
    expect(withoutTrace.calls[0]?.headers.has('traceparent')).toBe(false);
  });

  it('[web:api-client] accepts another route prefix', async () => {
    const { fetch, calls } = fakeFetch(json(200, ME));

    await client(fetch, { baseUrl: 'http://127.0.0.1:3001' }).api.read({ path: '/me', schema: MeResponse });

    expect(calls[0]?.url).toBe('http://127.0.0.1:3001/me');
  });

  it('[web:api-client] a read cancelled by whoever asked propagates the cancellation, without becoming API unavailable or going to the log', async () => {
    const controller = new AbortController();
    const abort = new DOMException('canceled', 'AbortError');
    const { fetch } = fakeFetch(abort);
    const logged: string[] = [];
    const { api } = client(fetch, {
      onError: (error) => {
        logged.push(error.kind);
      },
    });
    controller.abort();

    const error = await rejectionOf(api.read({ path: '/me', schema: MeResponse, signal: controller.signal }));

    expect(error).toBe(abort);
    expect(logged).toEqual([]);
  });

  it('[web:api-client] a network failure on a read with the signal still open is API unavailable, and goes to the log', async () => {
    const controller = new AbortController();
    const { fetch, calls } = fakeFetch(new TypeError('fetch failed'));
    const logged: { method: string; kind: string }[] = [];
    const { api } = client(fetch, {
      onError: (error, request) => {
        logged.push({ method: request.method, kind: error.kind });
      },
    });

    const error = await rejectionOf(api.read({ path: '/me', schema: MeResponse, signal: controller.signal }));

    expect(error).toMatchObject({ kind: 'unavailable', status: null, traceId: null });
    expect(calls).toHaveLength(1);
    expect(logged).toEqual([{ method: 'GET', kind: 'unavailable' }]);
  });

  it('[web:api-client] a write with a signal passes the signal to fetch', async () => {
    const controller = new AbortController();
    let received: AbortSignal | null | undefined;
    const api = createApiClient({
      fetch: (_input, init) => {
        received = init?.signal;
        return Promise.resolve(json(200, ME));
      },
    });

    await api.write({ method: 'POST', path: '/auth/login', body: {}, schema: MeResponse, signal: controller.signal });

    expect(received).toBe(controller.signal);
  });

  it('[web:api-client] without options, uses /api, the global fetch and generates UUID keys', async () => {
    const { fetch, calls } = fakeFetch(json(200, ME));
    const original = globalThis.fetch;
    globalThis.fetch = fetch;
    try {
      await createApiClient().write({ method: 'POST', path: '/auth/login', body: {}, schema: MeResponse });
    } finally {
      globalThis.fetch = original;
    }

    expect(calls[0]?.url).toBe('/api/auth/login');
    expect(calls[0]?.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('[web:api-client] without an injected wait, the new attempt really waits before retrying', async () => {
    const { fetch, calls } = fakeFetch(new TypeError('fetch failed'), json(200, ME));
    const started = Date.now();

    await createApiClient({ fetch }).write({ method: 'POST', path: '/auth/login', body: {}, schema: MeResponse });

    expect(calls).toHaveLength(2);
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
  });
});
