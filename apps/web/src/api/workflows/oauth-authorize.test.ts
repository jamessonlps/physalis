import { OauthRequestView } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';

import { createApiClient } from '../core/client';
import { safeReturnPath } from '../core/routing';
import { fetchOauthRequest } from '../endpoints/oauth';
import { authorizeSearchOf, toAuthorizeAppError, toAuthorizeAppRequest } from '../mappers/oauth';
import { oauthDecisionFailureOf } from '../presenters/oauth';
import { oauthKeys } from '../query-keys/oauth';
import { approveOauthAuthorization, denyOauthAuthorization } from './oauth-authorize';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const REQUEST = '00000000-0000-4000-8000-000000000301';
const SPACE = '00000000-0000-4000-8000-0000000000b1';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const AT = '2026-12-18T12:00:00.000Z';
const BACK = 'http://127.0.0.1:33418/callback?code=abc&state=xyz&iss=http%3A%2F%2F127.0.0.1%3A3001';

const VIEW = {
  id: REQUEST,
  client: { name: 'Claude Code', redirectHost: '127.0.0.1', local: true },
  requestedScopes: ['tasks:write'],
  expiresAt: AT,
};

const CONNECTION = {
  id: '00000000-0000-4000-8000-0000000000a1',
  name: 'Claude Code',
  kind: 'oauth',
  client: { name: 'Claude Code', redirectHost: '127.0.0.1' },
  agent: { id: '00000000-0000-4000-8000-0000000000f2', name: 'Claude Code' },
  createdBy: { id: '00000000-0000-4000-8000-0000000000e1', name: 'John' },
  scopes: [],
  places: [{ kind: 'workspace', path: [] }],
  createdAt: AT,
  lastUsedAt: null,
  expiresAt: null,
  revokedAt: null,
  openPeriod: null,
};

interface Call {
  method: string;
  url: string;
  body: unknown;
}

function routedClient(answer: (method: string, url: string) => Response) {
  const calls: Call[] = [];
  const api = createApiClient({
    createKey: () => 'key',
    wait: () => Promise.resolve(),
    maxWriteAttempts: 1,
    fetch: (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
      return Promise.resolve(answer(method, url));
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const apiError = (status: number, code: string, details: Record<string, unknown> = {}) => json(status, { error: { code, message: 'Error.', traceId: TRACE, details } });

describe('[web:oauth-authorize] the consent screen of "Connect" through the API', () => {
  it('[web:oauth-authorize] reads the request of the browser and shows the app with what it asked for', async () => {
    const { api, calls } = routedClient(() => json(200, VIEW));

    const view = await fetchOauthRequest(api, WS, REQUEST);

    expect(calls).toEqual([{ method: 'GET', url: `/api/workspaces/${WS}/oauth/requests/${REQUEST}`, body: undefined }]);
    expect(toAuthorizeAppRequest(view)).toEqual({ client: { name: 'Claude Code', redirectHost: '127.0.0.1', local: true }, requestedScopes: ['tasks:write'] });
    expect(oauthKeys.request(WS, REQUEST)).toEqual(['workspace', WS, 'oauth-request', REQUEST]);
    expect(OauthRequestView.parse(VIEW).id).toBe(REQUEST);
  });

  it('[web:oauth-authorize] approving sends the choice and goes back to the app with the address of the first answer', async () => {
    const { api, calls } = routedClient(() => json(200, { redirectTo: BACK, connection: CONNECTION }));

    expect(await approveOauthAuthorization(api, WS, REQUEST, { name: 'Claude Code', scopes: ['tasks:write'], places: [{ kind: 'space', id: SPACE }] })).toEqual({ kind: 'redirect', url: BACK });
    expect(calls).toEqual([
      { method: 'POST', url: `/api/workspaces/${WS}/oauth/requests/${REQUEST}/approve`, body: { name: 'Claude Code', scopes: ['tasks:write'], places: [{ kind: 'space', id: SPACE }] } },
    ]);
  });

  it('[web:oauth-authorize] a repetition brings no address: the screen says it is done', async () => {
    const approved = routedClient(() => json(200, { connection: CONNECTION }));
    expect(await approveOauthAuthorization(approved.api, WS, REQUEST, { name: 'Claude Code', scopes: [], places: [{ kind: 'workspace' }] })).toEqual({ kind: 'done', decision: 'approved' });
    expect(approved.calls[0]?.body).toEqual({ name: 'Claude Code', scopes: [], places: [{ kind: 'workspace' }] });

    const denied = routedClient(() => json(200, { redirectTo: null }));
    expect(await denyOauthAuthorization(denied.api, WS, REQUEST)).toEqual({ kind: 'done', decision: 'denied' });
  });

  it('[web:oauth-authorize] refusing sends the browser back to the app with the refusal', async () => {
    const back = 'http://127.0.0.1:33418/callback?error=access_denied&state=xyz';
    const { api, calls } = routedClient(() => json(200, { redirectTo: back }));

    expect(await denyOauthAuthorization(api, WS, REQUEST)).toEqual({ kind: 'redirect', url: back });
    expect(calls).toEqual([{ method: 'POST', url: `/api/workspaces/${WS}/oauth/requests/${REQUEST}/deny`, body: undefined }]);
  });

  it('[web:oauth-authorize] a request that is gone shows the expired screen, a refused choice and a failure keep the form', async () => {
    const gone = routedClient(() => apiError(404, 'not_found', { resource: 'oauth_request' }));
    expect(await approveOauthAuthorization(gone.api, WS, REQUEST, { name: 'a', scopes: [], places: [{ kind: 'workspace' }] })).toEqual({ kind: 'expired' });
    expect(await denyOauthAuthorization(gone.api, WS, REQUEST)).toEqual({ kind: 'expired' });

    const refused = routedClient(() => apiError(422, 'validation', { issues: [{ path: ['places'], code: 'invalid' }] }));
    expect(await approveOauthAuthorization(refused.api, WS, REQUEST, { name: 'a', scopes: [], places: [{ kind: 'workspace' }] })).toEqual({
      kind: 'failed',
      message: 'Physalis refused the choice. Check the name and places and try again.',
    });

    const down = routedClient(() => apiError(500, 'internal'));
    expect(await denyOauthAuthorization(down.api, WS, REQUEST)).toEqual({ kind: 'failed', message: "The authorization wasn't completed and nothing changed. Try again." });
    expect(oauthDecisionFailureOf(new Error('boom'))).toBe('failed');
  });

  it('[web:oauth-authorize] the address of the screen keeps only a request id and the error, which maps to the screen', () => {
    expect(authorizeSearchOf({ request: REQUEST, error: 'request_expired', other: 'x' })).toEqual({ request: REQUEST, error: 'request_expired' });
    expect(authorizeSearchOf({ request: '../../me', error: 3 })).toEqual({});
    expect(toAuthorizeAppError('request_expired')).toBe('request-expired');
    expect(toAuthorizeAppError('invalid_client')).toBe('invalid-client');
    expect(toAuthorizeAppError('invalid_request')).toBe('invalid-request');
    expect(toAuthorizeAppError('anything')).toBe('invalid-request');
  });

  it('[web:oauth-authorize] without a session, "Sign in" brings the person back to the same request', () => {
    expect(safeReturnPath(`/authorize?request=${REQUEST}`)).toBe(`/authorize?request=${REQUEST}`);
  });
});
