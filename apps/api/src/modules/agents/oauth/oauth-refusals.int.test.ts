import { ApproveOauthRequestResponse, DenyOauthRequestResponse, ErrorResponse, OauthTokenResponse } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createContractApp, loginOverHttp } from '../../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { rawPost, startApi, type RunningApi } from '../../../../test-kit/mcp-kit.ts';
import { OAUTH_BROWSER_COOKIE } from './protocol.ts';

const clock = movableClock(new Date());
const REGISTERED = 'http://127.0.0.1:33418/callback';

let testDb: TestDb;
let core: ApiCore;
let api: RunningApi;
let session: string;
let aurora: SeededWorkspace;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  api = await startApi(core, clock);
  session = await loginOverHttp(createContractApp(core, clock), 'dev@physalis.local', TEST_USER_PASSWORD);
  [aurora] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await api.close();
  await testDb.dispose();
});

const origin = () => `http://127.0.0.1:${String(api.port)}`;
const secret = () => randomBytes(32).toString('base64url');
const challengeOf = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

async function register(): Promise<string> {
  const response = await fetch(`${origin()}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'Client of test', redirect_uris: [REGISTERED] }),
  });
  expect(response.status).toBe(201);
  const body: unknown = await response.json();
  if (typeof body !== 'object' || body === null || !('client_id' in body) || typeof body.client_id !== 'string') throw new Error('the registration brings the client id');
  return body.client_id;
}

interface Authorization {
  readonly clientId: string;
  readonly verifier: string;
  readonly state: string;
  readonly redirectUri: string;
}

function authorizeUrl(auth: Authorization, overrides: Record<string, string> = {}): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: auth.clientId,
    redirect_uri: auth.redirectUri,
    code_challenge: challengeOf(auth.verifier),
    code_challenge_method: 'S256',
    state: auth.state,
    resource: `${origin()}/mcp`,
    ...overrides,
  });
  return `${origin()}/oauth/authorize?${params.toString()}`;
}

async function newAuthorization(): Promise<Authorization> {
  return { clientId: await register(), verifier: secret(), state: secret(), redirectUri: 'http://127.0.0.1:41000/callback' };
}

async function open(auth: Authorization): Promise<{ readonly requestId: string; readonly cookie: string }> {
  const response = await fetch(authorizeUrl(auth), { redirect: 'manual' });
  const location = new URL(response.headers.get('Location') ?? '', origin());
  return { requestId: location.searchParams.get('request') ?? '', cookie: (response.headers.get('Set-Cookie') ?? '').split(';')[0] ?? '' };
}

function consent(requestId: string, action: 'approve' | 'deny' | null, headers: Record<string, string>, body?: unknown, workspaceId = aurora.id): Promise<Response> {
  const url = `${origin()}/workspaces/${workspaceId}/oauth/requests/${requestId}${action === null ? '' : `/${action}`}`;
  if (action === null) return fetch(url, { headers });
  return fetch(url, {
    method: 'POST',
    headers: { 'Idempotency-Key': randomUUID(), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const APPROVAL = () => ({ name: 'Client of test', scopes: [], places: [{ kind: 'workspace' }] });

async function approvedCode(auth: Authorization): Promise<string> {
  const opened = await open(auth);
  const response = await consent(opened.requestId, 'approve', { Authorization: `Bearer ${session}`, Cookie: opened.cookie }, APPROVAL());
  const approved = ApproveOauthRequestResponse.parse(await response.json());
  return new URL(approved.redirectTo ?? '').searchParams.get('code') ?? '';
}

function token(fields: Record<string, string>, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${origin()}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(fields).toString(),
  });
}

describe('[api:oauth-refusals] what the OAuth endpoints refuse', () => {
  it('[api:oauth-refusals] plain PKCE goes back to the app as invalid_request; a redirect URI that was not registered never leaves the consent screen', async () => {
    const auth = await newAuthorization();

    const plain = await fetch(authorizeUrl(auth, { code_challenge_method: 'plain', code_challenge: auth.verifier }), { redirect: 'manual' });
    const back = new URL(plain.headers.get('Location') ?? '');
    expect(`${back.origin}${back.pathname}`).toBe(auth.redirectUri);
    expect(Object.fromEntries(back.searchParams)).toEqual({ error: 'invalid_request', state: auth.state, iss: origin() });

    const foreign = await fetch(authorizeUrl(auth, { redirect_uri: 'https://evil.example/callback' }), { redirect: 'manual' });
    expect(foreign.headers.get('Location')).toBe('/authorize?error=invalid_request');
    const unknown = await fetch(authorizeUrl({ ...auth, clientId: 'jsc_nobody' }), { redirect: 'manual' });
    expect(unknown.headers.get('Location')).toBe('/authorize?error=invalid_client');
  });

  it('[api:oauth-refusals] another browser does not read, approve or refuse the request; a personal token does not open the consent routes', async () => {
    const opened = await open(await newAuthorization());
    const otherBrowser = { Authorization: `Bearer ${session}`, Cookie: `${OAUTH_BROWSER_COOKIE}=${secret()}` };

    for (const action of [null, 'approve', 'deny'] as const) {
      const response = await consent(opened.requestId, action, otherBrowser, action === 'approve' ? APPROVAL() : undefined);
      expect(response.status).toBe(404);
      expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ resource: 'oauth_request' });
    }
    const agentToken = await consent(opened.requestId, null, { Authorization: `Bearer psp_${'k'.repeat(43)}`, Cookie: opened.cookie });
    expect(agentToken.status).toBe(401);
  });

  it('[api:oauth-refusals] a workspace that is not the person\'s gives the 404 of one that does not exist, and the request stays for the own workspace', async () => {
    const opened = await open(await newAuthorization());
    const browser = { Authorization: `Bearer ${session}`, Cookie: opened.cookie };

    for (const action of [null, 'approve', 'deny'] as const) {
      const response = await consent(opened.requestId, action, browser, action === 'approve' ? APPROVAL() : undefined, randomUUID());
      expect(response.status).toBe(404);
    }
    const own = await consent(opened.requestId, 'approve', browser, APPROVAL());
    expect(own.status).toBe(200);
    expect(ApproveOauthRequestResponse.parse(await own.json()).connection.kind).toBe('oauth');
  });

  it('[api:oauth-refusals] a request older than 10 minutes is gone, and the tokens never pass for each other at the wrong endpoints', async () => {
    const opened = await open(await newAuthorization());
    const browser = { Authorization: `Bearer ${session}`, Cookie: opened.cookie };
    const start = clock.now();
    clock.set(new Date(start.getTime() + 11 * 60_000));
    try {
      const expired = await consent(opened.requestId, 'approve', browser, APPROVAL());
      expect(expired.status).toBe(404);
      expect(ErrorResponse.parse(await expired.json()).error.details).toEqual({ resource: 'oauth_request' });
    } finally {
      clock.set(start);
    }

    const auth = await newAuthorization();
    const issued = OauthTokenResponse.parse(
      await (
        await token({ grant_type: 'authorization_code', client_id: auth.clientId, code: await approvedCode(auth), code_verifier: auth.verifier, redirect_uri: auth.redirectUri })
      ).json(),
    );
    expect((await fetch(`${origin()}/workspaces/${aurora.id}/connections`, { headers: { Authorization: `Bearer ${issued.access_token}` } })).status).toBe(401);
    expect((await consent(randomUUID(), null, { Authorization: `Bearer ${issued.access_token}` })).status).toBe(401);
    expect((await rawPost(api.port, { headers: { Authorization: `Bearer ${issued.refresh_token}` } })).status).toBe(401);
    for (const wrong of [issued.access_token, `psp_${'k'.repeat(43)}`]) {
      expect(await (await token({ grant_type: 'refresh_token', client_id: auth.clientId, refresh_token: wrong })).json()).toEqual({ error: 'invalid_grant' });
    }
  });

  it('[api:oauth-refusals] the person refuses: the app gets access_denied with its state, and the request no longer exists', async () => {
    const auth = await newAuthorization();
    const opened = await open(auth);
    const headers = { Authorization: `Bearer ${session}`, Cookie: opened.cookie };

    const denied = DenyOauthRequestResponse.parse(await (await consent(opened.requestId, 'deny', headers)).json());
    expect(Object.fromEntries(new URL(denied.redirectTo ?? '').searchParams)).toEqual({ error: 'access_denied', state: auth.state, iss: origin() });
    expect((await consent(opened.requestId, null, headers)).status).toBe(404);
  });

  it('[api:oauth-refusals] a wrong verifier spends the code; a reused code revokes the tokens issued with it', async () => {
    const wrong = await newAuthorization();
    const spent = await approvedCode(wrong);
    const fields = (auth: Authorization, code: string, verifier = auth.verifier) => ({
      grant_type: 'authorization_code',
      client_id: auth.clientId,
      code,
      code_verifier: verifier,
      redirect_uri: auth.redirectUri,
    });
    expect(await (await token(fields(wrong, spent, secret()))).json()).toEqual({ error: 'invalid_grant' });
    expect((await token(fields(wrong, spent))).status).toBe(400);

    const good = await newAuthorization();
    const code = await approvedCode(good);
    const issued = OauthTokenResponse.parse(await (await token(fields(good, code))).json());
    expect((await rawPost(api.port, { headers: { Authorization: `Bearer ${issued.access_token}` } })).status).toBe(200);
    expect((await rawPost(api.port, { host: `localhost:${String(api.port)}`, headers: { Authorization: `Bearer ${issued.access_token}` } })).status).toBe(200);

    expect(await (await token(fields(good, code))).json()).toEqual({ error: 'invalid_grant' });
    expect((await rawPost(api.port, { headers: { Authorization: `Bearer ${issued.access_token}` } })).status).toBe(401);
    expect(await (await token({ grant_type: 'refresh_token', client_id: good.clientId, refresh_token: issued.refresh_token })).json()).toEqual({ error: 'invalid_grant' });

    const log = api.logs.text();
    for (const value of [code, spent, good.state, good.verifier, issued.access_token, issued.refresh_token]) expect(log).not.toContain(value);
  });

  it('[api:oauth-refusals] a page in the browser (with an Origin) does not reach the protocol endpoints; a token for another resource is refused', async () => {
    expect((await token({ grant_type: 'refresh_token' }, { Origin: origin() })).status).toBe(403);
    const revoke = await fetch(`${origin()}/oauth/revoke`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://evil.example' }, body: 'token=x' });
    expect(revoke.status).toBe(403);

    const auth = await newAuthorization();
    const code = await approvedCode(auth);
    const other = await token({ grant_type: 'authorization_code', client_id: auth.clientId, code, code_verifier: auth.verifier, redirect_uri: auth.redirectUri, resource: 'http://127.0.0.1:1/mcp' });
    expect(await other.json()).toEqual({ error: 'invalid_target' });
  });
});
