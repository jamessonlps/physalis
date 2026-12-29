import { ApproveOauthRequestResponse, ConnectionSummary, CreateTaskToolOutput, GetSessionToolOutput, OauthRequestView } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { auth, extractWWWAuthenticateParams, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createContractApp, loginOverHttp } from '../../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { connectClient, errorOf, rawPost, startApi, structured, type RunningApi } from '../../../../test-kit/mcp-kit.ts';
import type { ClientMetadataFetcher } from '../../../platform/deps.ts';
import { OAUTH_BROWSER_COOKIE } from './protocol.ts';

const clock = movableClock(new Date());
const CIMD_URL = 'https://client.example.com/physalis/metadata.json';

let testDb: TestDb;
let core: ApiCore;
let api: RunningApi;
let session: string;
let aurora: SeededWorkspace;
const fetched: string[] = [];

const metadataReader: ClientMetadataFetcher = {
  fetch: (url) => {
    fetched.push(url);
    return Promise.resolve({
      ok: true,
      document: { client_id: CIMD_URL, client_name: 'Document app', redirect_uris: ['http://127.0.0.1:33418/callback'], token_endpoint_auth_method: 'none' },
      cacheControl: 'max-age=300',
    });
  },
};

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  api = await startApi(core, clock, {}, { oauthClientMetadata: metadataReader });
  session = await loginOverHttp(createContractApp(core, clock), 'dev@physalis.local', TEST_USER_PASSWORD);
  [aurora] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await api.close();
  await testDb.dispose();
});

const origin = () => `http://127.0.0.1:${String(api.port)}`;

function listIn(spaceId: string): string {
  const list = aurora.lists.find((candidate) => candidate.spaceId === spaceId);
  if (list === undefined) throw new Error('the seed has a list in each space');
  return list.id;
}

function memoryProvider(options: { readonly redirectUrl: string; readonly registeredRedirect: string; readonly clientMetadataUrl?: string }) {
  let information: OAuthClientInformationMixed | undefined;
  let saved: OAuthTokens | undefined;
  let verifier = '';
  const authorizations: URL[] = [];
  const state = randomUUID();
  const metadata: OAuthClientMetadata = { client_name: 'Claude Code', redirect_uris: [options.registeredRedirect], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] };
  const provider: OAuthClientProvider = {
    redirectUrl: options.redirectUrl,
    clientMetadata: metadata,
    ...(options.clientMetadataUrl === undefined ? {} : { clientMetadataUrl: options.clientMetadataUrl }),
    state: () => state,
    clientInformation: () => information,
    saveClientInformation: (value) => {
      information = value;
    },
    tokens: () => saved,
    saveTokens: (value) => {
      saved = value;
    },
    redirectToAuthorization: (url) => {
      authorizations.push(url);
    },
    saveCodeVerifier: (value) => {
      verifier = value;
    },
    codeVerifier: () => verifier,
  };
  return {
    provider,
    state,
    authorizations,
    information: () => information,
    tokens: () => {
      if (saved === undefined) throw new Error('the SDK saved no tokens');
      return saved;
    },
  };
}

async function openInBrowser(url: URL): Promise<{ readonly requestId: string; readonly cookie: string }> {
  expect(`${url.origin}${url.pathname}`).toBe(`${origin()}/oauth/authorize`);
  const response = await fetch(url, { redirect: 'manual' });
  expect(response.status).toBe(302);
  const location = new URL(response.headers.get('Location') ?? '', origin());
  expect(location.pathname).toBe('/authorize');
  const requestId = location.searchParams.get('request') ?? '';
  const cookie = (response.headers.get('Set-Cookie') ?? '').split(';')[0] ?? '';
  expect(cookie.startsWith(`${OAUTH_BROWSER_COOKIE}=`)).toBe(true);
  return { requestId, cookie };
}

async function approveInBrowser(opened: { readonly requestId: string; readonly cookie: string }, spaceId: string) {
  const headers = { Authorization: `Bearer ${session}`, Cookie: opened.cookie };
  const base = `${origin()}/workspaces/${aurora.id}/oauth/requests/${opened.requestId}`;
  const view = OauthRequestView.parse(await (await fetch(base, { headers })).json());
  const response = await fetch(`${base}/approve`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ name: view.client.name, scopes: ['tasks:write'], places: [{ kind: 'space', id: spaceId }] }),
  });
  expect(response.status).toBe(200);
  const approved = ApproveOauthRequestResponse.parse(await response.json());
  if (approved.redirectTo === undefined) throw new Error('the first approval brings the address back to the app');
  return { view, connection: approved.connection, back: new URL(approved.redirectTo) };
}

describe('[api:oauth-flow] an MCP client connects by OAuth with the official SDK', () => {
  it('[api:oauth-flow] discovery, dynamic registration, PKCE, approval in one space, a code to another loopback port, the agent inside the space only, rotation, reuse and revocation', async () => {
    const [inside, outside] = aurora.spaceIds;
    const serverUrl = `${origin()}/mcp`;

    const unauthenticated = await rawPost(api.port);
    expect(unauthenticated.status).toBe(401);
    const { resourceMetadataUrl } = extractWWWAuthenticateParams(new Response(null, { headers: { 'WWW-Authenticate': String(unauthenticated.headers['www-authenticate']) } }));
    expect(resourceMetadataUrl?.href).toBe(`${origin()}/.well-known/oauth-protected-resource/mcp`);

    const client = memoryProvider({ redirectUrl: 'http://127.0.0.1:50123/callback', registeredRedirect: 'http://127.0.0.1:33418/callback' });
    expect(await auth(client.provider, { serverUrl, ...(resourceMetadataUrl === undefined ? {} : { resourceMetadataUrl }) })).toBe('REDIRECT');
    expect(client.information()?.client_id).toMatch(/^jsc_/);
    const [authorization] = client.authorizations;
    if (authorization === undefined) throw new Error('the SDK opened the authorization');
    expect(Object.fromEntries(authorization.searchParams)).toMatchObject({
      response_type: 'code',
      code_challenge_method: 'S256',
      redirect_uri: 'http://127.0.0.1:50123/callback',
      state: client.state,
      resource: serverUrl,
    });
    expect(authorization.searchParams.has('scope')).toBe(false);

    const approved = await approveInBrowser(await openInBrowser(authorization), inside);
    expect(approved.view).toMatchObject({ client: { name: 'Claude Code', redirectHost: '127.0.0.1', local: true }, requestedScopes: [] });
    expect(approved.connection).toMatchObject({ kind: 'oauth', client: { name: 'Claude Code', redirectHost: '127.0.0.1' }, scopes: ['tasks:write'], expiresAt: null });
    expect(`${approved.back.origin}${approved.back.pathname}`).toBe('http://127.0.0.1:50123/callback');
    expect(approved.back.searchParams.get('state')).toBe(client.state);
    expect(approved.back.searchParams.get('iss')).toBe(origin());

    expect(await auth(client.provider, { serverUrl, authorizationCode: approved.back.searchParams.get('code') ?? '' })).toBe('AUTHORIZED');
    const first = client.tokens();
    expect(first).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'tasks:write' });
    expect(first.access_token).toMatch(/^psa_/);
    expect(first.refresh_token).toMatch(/^psr_/);

    const mcp = await connectClient(serverUrl, first.access_token);
    const sessionView = structured(await mcp.call('get_session', {}), GetSessionToolOutput);
    expect(sessionView.connection).toMatchObject({ id: approved.connection.id, scopes: ['tasks:write'] });
    const created = structured(await mcp.call('create_task', { listId: listIn(inside), title: 'Task by OAuth', idempotencyKey: randomUUID() }), CreateTaskToolOutput);
    expect(created.ref).toMatch(/^TASK-/);
    expect(errorOf(await mcp.call('create_task', { listId: listIn(outside), title: 'Outside the space', idempotencyKey: randomUUID() }))).toMatchObject({
      code: 'not_found',
      details: { resource: 'list' },
    });
    await mcp.close();

    expect(await auth(client.provider, { serverUrl })).toBe('AUTHORIZED');
    const second = client.tokens();
    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect((await rawPost(api.port, { headers: { Authorization: `Bearer ${second.access_token}` }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).status).toBe(200);
    const information = client.information();
    if (information === undefined) throw new Error('the client is registered');
    const reuse = await fetch(`${origin()}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: information.client_id, refresh_token: first.refresh_token ?? '', resource: serverUrl }).toString(),
    });
    expect(reuse.status).toBe(400);
    expect(await reuse.json()).toEqual({ error: 'invalid_grant' });
    expect((await rawPost(api.port, { headers: { Authorization: `Bearer ${second.access_token}` } })).status).toBe(401);

    const again = memoryProvider({ redirectUrl: 'http://localhost:50999/callback', registeredRedirect: 'http://localhost:33418/callback' });
    expect(await auth(again.provider, { serverUrl })).toBe('REDIRECT');
    const [secondAuthorization] = again.authorizations;
    if (secondAuthorization === undefined) throw new Error('the SDK opened the authorization');
    const third = await approveInBrowser(await openInBrowser(secondAuthorization), inside);
    expect(await auth(again.provider, { serverUrl, authorizationCode: third.back.searchParams.get('code') ?? '' })).toBe('AUTHORIZED');
    const working = again.tokens().access_token;
    expect((await rawPost(api.port, { headers: { Authorization: `Bearer ${working}` }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).status).toBe(200);

    const revoked = await fetch(`${origin()}/workspaces/${aurora.id}/connections/${third.connection.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${session}`, 'Idempotency-Key': randomUUID() },
    });
    expect(ConnectionSummary.parse(await revoked.json()).revokedAt).not.toBeNull();
    const closed = await rawPost(api.port, { headers: { Authorization: `Bearer ${working}` } });
    expect(closed.status).toBe(401);
    expect(String(closed.headers['www-authenticate'])).toContain('error="invalid_token"');
  });

  it('[api:oauth-flow] a client identified by a metadata document is read by the injected reader, cached, and authorizes the same way', async () => {
    const [inside] = aurora.spaceIds;
    const serverUrl = `${origin()}/mcp`;
    const client = memoryProvider({ redirectUrl: 'http://127.0.0.1:50321/callback', registeredRedirect: 'http://127.0.0.1:33418/callback', clientMetadataUrl: CIMD_URL });

    expect(await auth(client.provider, { serverUrl })).toBe('REDIRECT');
    expect(client.information()?.client_id).toBe(CIMD_URL);
    const [authorization] = client.authorizations;
    if (authorization === undefined) throw new Error('the SDK opened the authorization');
    const approved = await approveInBrowser(await openInBrowser(authorization), inside);
    expect(approved.view.client).toEqual({ name: 'Document app', redirectHost: '127.0.0.1', local: true });
    expect(await auth(client.provider, { serverUrl, authorizationCode: approved.back.searchParams.get('code') ?? '' })).toBe('AUTHORIZED');
    expect(client.tokens().access_token).toMatch(/^psa_/);

    const later = memoryProvider({ redirectUrl: 'http://127.0.0.1:50322/callback', registeredRedirect: 'http://127.0.0.1:33418/callback', clientMetadataUrl: CIMD_URL });
    expect(await auth(later.provider, { serverUrl })).toBe('REDIRECT');
    const [secondAuthorization] = later.authorizations;
    if (secondAuthorization === undefined) throw new Error('the SDK opened the authorization');
    expect((await openInBrowser(secondAuthorization)).requestId).not.toBe('');
    expect(fetched).toEqual([CIMD_URL]);
  });
});
