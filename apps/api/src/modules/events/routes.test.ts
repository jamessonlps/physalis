import { EVENTS_RETRY_AFTER_SECONDS, ErrorResponse } from '@physalis/contracts';
import { PersistenceError } from '@physalis/core';
import { describe, expect, it } from 'vitest';
import { createOpenApiDocument } from '../../platform/openapi/document.ts';
import { createEventsApp, sseReader } from '../../../test-kit/events-kit.ts';
import { BEARER, MCP_TOKEN_TEXT, ORIGIN, TOKEN } from '../../../test-kit/fake-core.ts';

describe('[api:events-origin-and-session] GET /events', () => {
  it('[api:events-origin-and-session] without a session, with an unknown token and with an MCP token gives 401, and the hub is not even called', async () => {
    const { app, feed } = createEventsApp();

    const none = await app.request('/events');
    const unknown = await app.request('/events', { headers: { Authorization: `Bearer ${'x'.repeat(43)}` } });
    const mcp = await app.request('/events', { headers: { Authorization: `Bearer ${MCP_TOKEN_TEXT}` } });
    const otherScheme = await app.request('/events', { headers: { Authorization: 'Basic abc', Cookie: `physalis_session=${TOKEN}` } });

    for (const response of [none, unknown, mcp, otherScheme]) {
      expect(response.status).toBe(401);
      expect(ErrorResponse.parse(await response.json()).error.code).toBe('unauthenticated');
    }
    expect(feed.subscribeCalls()).toBe(0);
  });

  it('[api:events-origin-and-session] an Origin from outside the list and Sec-Fetch-Site cross-site give 403, before any session or listener', async () => {
    const { app, feed } = createEventsApp();

    const foreign = await app.request('/events', { headers: { ...BEARER, Origin: 'http://evil.example' } });
    const withCookie = await app.request('/events', { headers: { Cookie: `physalis_session=${TOKEN}`, Origin: 'null' } });
    const crossSite = await app.request('/events', { headers: { ...BEARER, 'Sec-Fetch-Site': 'cross-site' } });
    const crossSiteAnonymous = await app.request('/events', { headers: { 'Sec-Fetch-Site': 'cross-site' } });

    for (const response of [foreign, withCookie, crossSite, crossSiteAnonymous]) {
      expect(response.status).toBe(403);
      expect(ErrorResponse.parse(await response.json()).error).toMatchObject({ code: 'forbidden', message: 'Origin not allowed.' });
    }
    expect(feed.subscribeCalls()).toBe(0);
  });

  it('[api:events-origin-and-session] without Origin it passes (a GET from the same site), and with an Origin from the list, a cookie or a Bearer they open the stream with the ready', async () => {
    const { app, hub } = createEventsApp();

    const bearer = await app.request('/events', { headers: BEARER });
    const sameOrigin = await app.request('/events', { headers: { Cookie: `physalis_session=${TOKEN}`, 'Sec-Fetch-Site': 'same-origin' } });
    const listed = await app.request('/events', { headers: { ...BEARER, Origin: ORIGIN } });

    for (const response of [bearer, sameOrigin, listed]) {
      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Type')).toBe('text/event-stream; charset=utf-8');
      expect(response.headers.get('Cache-Control')).toBe('no-cache, no-transform');
      expect(response.headers.get('X-Accel-Buffering')).toBe('no');
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(response.headers.get('X-Trace-Id')).not.toBeNull();
      expect(await sseReader(response).next()).toEqual({ event: 'ready', data: { v: 1 } });
    }
    expect(hub.streamCount()).toBe(3);
  });

  it('[api:events-origin-and-session] Last-Event-ID is ignored: the stream starts at the ready, repeating nothing', async () => {
    const { app, feed } = createEventsApp();
    feed.emit({ type: 'resync' });

    const response = await app.request('/events', { headers: { ...BEARER, 'Last-Event-ID': '42' } });
    const reader = sseReader(response);

    expect(await reader.next()).toEqual({ event: 'ready', data: { v: 1 } });
    feed.emit({ type: 'resync' });
    expect(await reader.next()).toEqual({ event: 'resync', data: { v: 1 } });
  });

  it('[api:events-origin-and-session] openapi.json declares the route: 200 text/event-stream, 401, 403, 429 with Retry-After, 500 and 503, with a cookie or a Bearer', () => {
    const operation = createOpenApiDocument().paths?.['/events']?.get;

    expect(operation).toBeDefined();
    const responses = operation?.responses ?? {};
    expect(Object.keys(responses)).toEqual(['200', '401', '403', '429', '500', '503']);
    expect(JSON.stringify(responses['200'])).toContain('text/event-stream');
    expect(JSON.stringify(responses['429'])).toContain('Retry-After');
    expect(operation?.security).toEqual([{ cookieAuth: [] }, { bearerAuth: [] }]);
    expect(operation?.description).toContain('Last-Event-ID');
  });

  it('[api:events-origin-and-session] database down when reading the workspaces or when starting the listener gives 503 unavailable; any other error, 500 with no detail', async () => {
    const readsFail = createEventsApp({ core: { listWorkspaces: () => Promise.reject(new PersistenceError('57P01', undefined)) } });
    const listenFails = createEventsApp();
    listenFails.feed.failNext(new PersistenceError(undefined, undefined));
    const bug = createEventsApp({ core: { listWorkspaces: () => Promise.reject(new Error('internal-secret-detail')) } });

    const first = await readsFail.app.request('/events', { headers: BEARER });
    const second = await listenFails.app.request('/events', { headers: BEARER });
    const third = await bug.app.request('/events', { headers: BEARER });

    for (const response of [first, second]) {
      expect(response.status).toBe(503);
      expect(ErrorResponse.parse(await response.json()).error.code).toBe('unavailable');
    }
    expect(third.status).toBe(500);
    expect(await third.text()).not.toContain('internal-secret-detail');
    expect(readsFail.hub.streamCount() + listenFails.hub.streamCount() + bug.hub.streamCount()).toBe(0);
  });

  it('[api:events-origin-and-session] the server shutting down refuses the new stream with 503 unavailable', async () => {
    const { app, hub } = createEventsApp();
    await hub.close();

    const response = await app.request('/events', { headers: BEARER });

    expect(response.status).toBe(503);
    expect(ErrorResponse.parse(await response.json()).error.code).toBe('unavailable');
  });

  it('[api:events-limit-per-person] the 429 carries the rate_limited code and the Retry-After from the constant', async () => {
    const { app } = createEventsApp();
    for (let index = 0; index < 8; index += 1) expect((await app.request('/events', { headers: BEARER })).status).toBe(200);

    const refused = await app.request('/events', { headers: BEARER });

    expect(refused.status).toBe(429);
    expect(refused.headers.get('Retry-After')).toBe(String(EVENTS_RETRY_AFTER_SECONDS));
    expect(ErrorResponse.parse(await refused.json()).error.code).toBe('rate_limited');
  });
});
