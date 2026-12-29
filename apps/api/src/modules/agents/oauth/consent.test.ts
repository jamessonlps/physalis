import { ApproveOauthRequestResponse, DenyOauthRequestResponse, ErrorResponse, notFound, OauthRequestView } from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, CONNECTION, createTestApp, jsonInit, WORKSPACE_ID } from '../../../../test-kit/fake-core.ts';
import { OAUTH_BROWSER_COOKIE } from './protocol.ts';

const NOW = new Date('2026-12-18T12:00:00.000Z');
const REQUEST_ID = '019a0000-0000-7000-8000-000000009001';
const BASE = `/workspaces/${WORKSPACE_ID}/oauth/requests/${REQUEST_ID}`;
const BINDING = 'b'.repeat(43);
const COOKIE = { Cookie: `${OAUTH_BROWSER_COOKIE}=${BINDING}` };
const KEY = { 'Idempotency-Key': 'key-1' };
const OAUTH_CONNECTION = { ...CONNECTION, kind: 'oauth' as const, client: { name: 'Claude Code', redirectHost: '127.0.0.1' }, expiresAt: null };
const VIEW = OauthRequestView.parse({
  id: REQUEST_ID,
  client: { name: 'Claude Code', redirectHost: '127.0.0.1', local: true },
  requestedScopes: ['tasks:write'],
  expiresAt: '2026-12-18T12:10:00.000Z',
});
const BODY = { name: 'Claude Code', scopes: ['tasks:write'], places: [{ kind: 'workspace' }] };
const BACK = 'http://127.0.0.1:43123/callback?code=c0de&state=s&iss=http%3A%2F%2F127.0.0.1%3A8080';

function setup(core: Partial<ApiCore>) {
  return createTestApp({ core, clock: { now: () => NOW } });
}

describe('[api:oauth-metadata] the consent screen routes', () => {
  it('[api:oauth-metadata] reading the request passes the cookie of this browser to the core', async () => {
    const getOauthRequest = vi.fn<ApiCore['getOauthRequest']>(() => Promise.resolve(VIEW));
    const { app } = setup({ getOauthRequest });

    const response = await app.request(BASE, { headers: { ...BEARER, ...COOKIE } });

    expect(response.status).toBe(200);
    expect(OauthRequestView.parse(await response.json())).toEqual(VIEW);
    expect(getOauthRequest).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') }, REQUEST_ID, BINDING, NOW);
  });

  it('[api:oauth-metadata] without the cookie the core gets an empty binding, and its not_found comes out as 404 oauth_request', async () => {
    const getOauthRequest = vi.fn<ApiCore['getOauthRequest']>(() => Promise.reject(new DomainFailure(notFound('oauth_request'))));
    const { app } = setup({ getOauthRequest });

    const response = await app.request(BASE, { headers: BEARER });

    expect(response.status).toBe(404);
    expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ resource: 'oauth_request' });
    expect(getOauthRequest.mock.lastCall?.[2]).toBe('');
  });

  it('[api:oauth-metadata] approving returns the address back to the app once, never cached; the repetition brings only the connection', async () => {
    const approveOauthRequest = vi
      .fn<ApiCore['approveOauthRequest']>()
      .mockResolvedValueOnce({ response: { redirectTo: BACK, connection: OAUTH_CONNECTION }, replayed: false })
      .mockResolvedValueOnce({ response: { connection: OAUTH_CONNECTION }, replayed: true });
    const { app } = setup({ approveOauthRequest });

    const first = await app.request(`${BASE}/approve`, jsonInit(BODY, { ...BEARER, ...COOKIE, ...KEY }));
    expect(first.status).toBe(200);
    expect(first.headers.get('Cache-Control')).toBe('no-store');
    expect(first.headers.get('Idempotency-Replayed')).toBeNull();
    expect(ApproveOauthRequestResponse.parse(await first.json())).toEqual({ redirectTo: BACK, connection: OAUTH_CONNECTION });
    expect(approveOauthRequest).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE_ID }), REQUEST_ID, BINDING, BODY, 'key-1', NOW);

    const again = await app.request(`${BASE}/approve`, jsonInit(BODY, { ...BEARER, ...KEY }));
    expect(again.headers.get('Idempotency-Replayed')).toBe('true');
    expect(await again.json()).toEqual({ connection: OAUTH_CONNECTION });
    expect(approveOauthRequest.mock.lastCall?.[2]).toBe('');
  });

  it('[api:oauth-metadata] refusing returns the address with access_denied once; the repetition brings null', async () => {
    const denyOauthRequest = vi
      .fn<ApiCore['denyOauthRequest']>()
      .mockResolvedValueOnce({ response: { redirectTo: 'http://127.0.0.1:43123/callback?error=access_denied' }, replayed: false })
      .mockResolvedValueOnce({ response: { redirectTo: null }, replayed: true });
    const { app } = setup({ denyOauthRequest });
    const deny = (headers: Record<string, string>) => app.request(`${BASE}/deny`, { method: 'POST', headers: { ...BEARER, ...KEY, ...headers } });

    const first = await deny(COOKIE);
    expect(first.headers.get('Cache-Control')).toBe('no-store');
    expect(DenyOauthRequestResponse.parse(await first.json())).toEqual({ redirectTo: 'http://127.0.0.1:43123/callback?error=access_denied' });
    expect(denyOauthRequest).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE_ID }), REQUEST_ID, BINDING, 'key-1', NOW);

    const again = await deny({});
    expect(again.headers.get('Idempotency-Replayed')).toBe('true');
    expect(await again.json()).toEqual({ redirectTo: null });
    expect(denyOauthRequest.mock.lastCall?.[2]).toBe('');
  });
});
