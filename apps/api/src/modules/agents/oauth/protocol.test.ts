import { OauthErrorResponse, OauthRegistrationResponse, OauthTokenResponse } from '@physalis/contracts';
import type { ApiCore, OauthClientRecord, OauthTokenOutcome } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { createTestApp } from '../../../../test-kit/fake-core.ts';
import type { ClientMetadataFetcher } from '../../../platform/deps.ts';
import { OAUTH_AUTHORIZATIONS_PER_MINUTE, OAUTH_BROWSER_COOKIE, OAUTH_REGISTRATIONS_PER_MINUTE } from './protocol.ts';

const NOW = new Date('2026-12-18T12:00:00.000Z');
const ORIGIN = 'http://127.0.0.1:8080';
const REDIRECT = 'http://127.0.0.1:43123/callback';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const BINDING = 'b'.repeat(43);
const REQUEST_ID = '019a0000-0000-7000-8000-000000009001';
const ACCESS = `psa_${'a'.repeat(43)}`;
const REFRESH = `psr_${'r'.repeat(43)}`;
const CLIENT: OauthClientRecord = { ref: '019a0000-0000-7000-8000-000000009101', clientId: 'jsc_registered', clientName: 'Claude Code', redirectUris: [REDIRECT] };
const METADATA_URL = 'https://client.example.com/oauth/metadata.json';

type IssuedTokens = Extract<OauthTokenOutcome, { ok: true }>['tokens'];

function setup(core: Partial<ApiCore> = {}, oauthClientMetadata?: ClientMetadataFetcher) {
  return createTestApp({ core, clock: { now: () => NOW }, ...(oauthClientMetadata === undefined ? {} : { oauthClientMetadata }) });
}

function form(fields: Record<string, string>, headers: Record<string, string> = {}): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(fields).toString() };
}

async function oauthErrorOf(response: Response) {
  return OauthErrorResponse.parse(await response.json()).error;
}

function authorizeUrl(params: Record<string, string | null> = {}): string {
  const all: Record<string, string | null> = {
    response_type: 'code',
    client_id: CLIENT.clientId,
    redirect_uri: 'http://127.0.0.1:50000/callback',
    code_challenge: CHALLENGE,
    code_challenge_method: 'S256',
    state: 'the-state',
    resource: `${ORIGIN}/mcp`,
    scope: 'tasks:write unknown',
    ...params,
  };
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(all)) if (value !== null) query.set(key, value);
  return `${ORIGIN}/oauth/authorize?${query.toString()}`;
}

function backParams(response: Response): Record<string, string> {
  return Object.fromEntries(new URL(response.headers.get('Location') ?? '').searchParams);
}

describe('[api:oauth-metadata] the discovery documents', () => {
  it('[api:oauth-metadata] the protected resource metadata names /mcp of the origin the client used and its authorization server, at both addresses', async () => {
    const { app } = setup();
    for (const path of ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource']) {
      const response = await app.request(`http://localhost:5173${path}`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        resource: 'http://localhost:5173/mcp',
        authorization_servers: ['http://localhost:5173'],
        bearer_methods_supported: ['header'],
        resource_name: 'Physalis',
      });
    }
  });

  it('[api:oauth-metadata] the authorization server metadata offers only public clients with PKCE S256, the refresh token, the registration and the metadata documents', async () => {
    const { app } = setup();
    const response = await app.request(`${ORIGIN}/.well-known/oauth-authorization-server`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/oauth/authorize`,
      token_endpoint: `${ORIGIN}/oauth/token`,
      registration_endpoint: `${ORIGIN}/oauth/register`,
      revocation_endpoint: `${ORIGIN}/oauth/revoke`,
      scopes_supported: ['tasks:write', 'attachments:write', 'docs:write', 'docs:archive', 'structure:write'],
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
  });

  it('[api:oauth-metadata] another Host is refused, and so is a POST with an Origin (a page in the browser never reaches the endpoints)', async () => {
    const revokeOauthToken = vi.fn(() => Promise.resolve());
    const { app } = setup({ revokeOauthToken });

    expect((await app.request('http://evil.example/.well-known/oauth-authorization-server')).status).toBe(403);
    expect((await app.request('http://evil.example/oauth/revoke', form({ token: ACCESS }))).status).toBe(403);
    expect((await app.request(`${ORIGIN}/oauth/revoke`, form({ token: ACCESS }, { Origin: ORIGIN }))).status).toBe(403);
    expect(revokeOauthToken).not.toHaveBeenCalled();
  });
});

describe('[api:oauth-metadata] dynamic registration', () => {
  const registered = () =>
    vi.fn<ApiCore['registerOauthClient']>((input) => Promise.resolve({ clientId: 'jsc_new', clientName: input.clientName, redirectUris: input.redirectUris, issuedAt: NOW }));

  it('[api:oauth-metadata] a public client with loopback or https redirect URIs gets an id, without a secret; without a name, the host of the first URI names it', async () => {
    const registerOauthClient = registered();
    const { app } = setup({ registerOauthClient });

    const response = await app.request(`${ORIGIN}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ redirect_uris: [REDIRECT, 'https://app.example.com/cb'], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] }),
    });

    expect(response.status).toBe(201);
    expect(OauthRegistrationResponse.parse(await response.json())).toEqual({
      client_id: 'jsc_new',
      client_id_issued_at: Math.floor(NOW.getTime() / 1000),
      client_name: '127.0.0.1',
      redirect_uris: [REDIRECT, 'https://app.example.com/cb'],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    });
    expect(registerOauthClient).toHaveBeenCalledWith({ clientName: '127.0.0.1', redirectUris: [REDIRECT, 'https://app.example.com/cb'] }, NOW);

    await app.request(`${ORIGIN}/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ redirect_uris: [REDIRECT], client_name: 'Claude Code' }) });
    expect(registerOauthClient).toHaveBeenLastCalledWith({ clientName: 'Claude Code', redirectUris: [REDIRECT] }, NOW);
  });

  it('[api:oauth-metadata] a confidential client, a body that is not JSON or a plain http redirect URI to the network is refused', async () => {
    const registerOauthClient = registered();
    const { app } = setup({ registerOauthClient });
    const post = (body: string) => app.request(`${ORIGIN}/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });

    const confidential = await post(JSON.stringify({ redirect_uris: [REDIRECT], token_endpoint_auth_method: 'client_secret_basic' }));
    expect(confidential.status).toBe(400);
    expect(await oauthErrorOf(confidential)).toBe('invalid_client_metadata');
    expect(await oauthErrorOf(await post('not json'))).toBe('invalid_client_metadata');
    const network = await post(JSON.stringify({ redirect_uris: ['http://app.example.com/cb'] }));
    expect(network.status).toBe(400);
    expect(await oauthErrorOf(network)).toBe('invalid_redirect_uri');
    expect(registerOauthClient).not.toHaveBeenCalled();
  });

  it('[api:oauth-metadata] each address registers at most 10 clients a minute; the forwarded address, the socket address and an unknown one have their own windows', async () => {
    const { app } = setup({ registerOauthClient: registered() });
    const register = (headers: Record<string, string> = {}, env?: unknown) =>
      app.request(`${ORIGIN}/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ redirect_uris: [REDIRECT] }) }, env);

    for (let index = 0; index < OAUTH_REGISTRATIONS_PER_MINUTE; index += 1) expect((await register({ 'X-Forwarded-For': 'spoofed, 203.0.113.7' })).status).toBe(201);
    const limited = await register({ 'X-Forwarded-For': '203.0.113.7' });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBe('60');
    expect(await oauthErrorOf(limited)).toBe('temporarily_unavailable');

    expect((await register({}, { incoming: { socket: { remoteAddress: '203.0.113.7' } } })).status).toBe(429);
    expect((await register({ 'X-Forwarded-For': ' , ' }, { incoming: { socket: { remoteAddress: '198.51.100.1' } } })).status).toBe(201);
    expect((await register()).status).toBe(201);
  });
});

describe('[api:oauth-metadata] the authorization endpoint', () => {
  const opened = () => vi.fn<ApiCore['createOauthRequest']>(() => Promise.resolve(REQUEST_ID));
  const known = (client: OauthClientRecord | null = CLIENT) => vi.fn<ApiCore['findOauthClient']>(() => Promise.resolve(client));

  it('[api:oauth-metadata] each address opens at most 30 authorization requests a minute; past that nothing is read or kept', async () => {
    const createOauthRequest = opened();
    const findOauthClient = known();
    const { app } = setup({ findOauthClient, createOauthRequest });
    const authorize = (address: string) => app.request(authorizeUrl(), { headers: { 'X-Forwarded-For': address } });

    for (let index = 0; index < OAUTH_AUTHORIZATIONS_PER_MINUTE; index += 1) expect((await authorize('203.0.113.7')).status).toBe(302);
    const limited = await authorize('203.0.113.7');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBe('60');
    expect(await oauthErrorOf(limited)).toBe('temporarily_unavailable');
    expect(findOauthClient).toHaveBeenCalledTimes(OAUTH_AUTHORIZATIONS_PER_MINUTE);
    expect(createOauthRequest).toHaveBeenCalledTimes(OAUTH_AUTHORIZATIONS_PER_MINUTE);

    expect((await authorize('198.51.100.1')).status).toBe(302);
  });

  it('[api:oauth-metadata] a valid request is kept, bound to this browser by a cookie, and the browser goes to the consent screen', async () => {
    const createOauthRequest = opened();
    const { app } = setup({ findOauthClient: known(), createOauthRequest });

    const response = await app.request(authorizeUrl());

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(`/authorize?request=${REQUEST_ID}`);
    const cookie = response.headers.get('Set-Cookie') ?? '';
    expect(cookie).toMatch(new RegExp(`^${OAUTH_BROWSER_COOKIE}=[A-Za-z0-9_-]{43}; Max-Age=86400; Path=/; HttpOnly; SameSite=Lax$`));
    const binding = cookie.split(';')[0]?.split('=')[1];
    expect(createOauthRequest).toHaveBeenCalledWith(
      {
        clientRef: CLIENT.ref,
        redirectUri: 'http://127.0.0.1:50000/callback',
        codeChallenge: CHALLENGE,
        state: 'the-state',
        resource: `${ORIGIN}/mcp`,
        issuer: ORIGIN,
        requestedScopes: ['tasks:write'],
        browserBinding: binding,
      },
      NOW,
    );
  });

  it('[api:oauth-metadata] the browser keeps its binding across requests; a cookie of another shape is replaced; without scope the request asks for nothing; localhost is the same resource', async () => {
    const createOauthRequest = opened();
    const { app } = setup({ findOauthClient: known(), createOauthRequest });

    await app.request(authorizeUrl({ scope: null, resource: 'http://localhost:8080/mcp' }), { headers: { Cookie: `${OAUTH_BROWSER_COOKIE}=${BINDING}` } });
    expect(createOauthRequest).toHaveBeenLastCalledWith(expect.objectContaining({ browserBinding: BINDING, requestedScopes: [] }), NOW);

    await app.request(authorizeUrl(), { headers: { Cookie: `${OAUTH_BROWSER_COOKIE}=short` } });
    expect(createOauthRequest.mock.lastCall?.[0].browserBinding).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(createOauthRequest.mock.lastCall?.[0].browserBinding).not.toBe('short');
  });

  it('[api:oauth-metadata] before the redirect URI is trusted, an error opens the consent screen with it, never the app', async () => {
    const createOauthRequest = opened();
    const { app } = setup({ findOauthClient: known(), createOauthRequest });
    const location = async (url: string) => (await app.request(url)).headers.get('Location');

    expect(await location(authorizeUrl({ client_id: null }))).toBe('/authorize?error=invalid_request');
    expect(await location(authorizeUrl({ redirect_uri: null }))).toBe('/authorize?error=invalid_request');
    expect(await location(authorizeUrl({ redirect_uri: 'http://127.0.0.1:50000/other' }))).toBe('/authorize?error=invalid_request');
    expect(await location(authorizeUrl({ redirect_uri: 'https://evil.example/callback' }))).toBe('/authorize?error=invalid_request');

    const unknown = setup({ findOauthClient: known(null) });
    expect((await unknown.app.request(authorizeUrl())).headers.get('Location')).toBe('/authorize?error=invalid_client');
    expect(createOauthRequest).not.toHaveBeenCalled();
  });

  it('[api:oauth-metadata] after it, an error goes back to the app with the state and the issuer', async () => {
    const createOauthRequest = opened();
    const { app } = setup({ findOauthClient: known(), createOauthRequest });
    const back = async (params: Record<string, string | null>) => backParams(await app.request(authorizeUrl(params)));

    expect(await back({ response_type: 'token' })).toEqual({ error: 'unsupported_response_type', state: 'the-state', iss: ORIGIN });
    expect(await back({ code_challenge_method: 'plain' })).toEqual({ error: 'invalid_request', state: 'the-state', iss: ORIGIN });
    expect(await back({ code_challenge: null })).toEqual({ error: 'invalid_request', state: 'the-state', iss: ORIGIN });
    expect(await back({ code_challenge: 'short' })).toEqual({ error: 'invalid_request', state: 'the-state', iss: ORIGIN });
    expect(await back({ state: null })).toEqual({ error: 'invalid_request', iss: ORIGIN });
    expect(await back({ state: 's'.repeat(1001) })).toEqual({ error: 'invalid_request', state: 's'.repeat(1001), iss: ORIGIN });
    expect(await back({ resource: null })).toEqual({ error: 'invalid_request', state: 'the-state', iss: ORIGIN });
    expect(await back({ resource: 'http://127.0.0.1:9999/mcp' })).toEqual({ error: 'invalid_target', state: 'the-state', iss: ORIGIN });
    expect(createOauthRequest).not.toHaveBeenCalled();
  });

  it('[api:oauth-metadata] a client id that is an https URL is read from its metadata document and cached with its Cache-Control', async () => {
    const stored: OauthClientRecord = { ref: CLIENT.ref, clientId: METADATA_URL, clientName: 'App', redirectUris: [REDIRECT] };
    const storeOauthMetadataClient = vi.fn<ApiCore['storeOauthMetadataClient']>(() => Promise.resolve(stored));
    const fetcher = { fetch: vi.fn<ClientMetadataFetcher['fetch']>(() => Promise.resolve({ ok: true, document: { client_id: METADATA_URL, client_name: 'App', redirect_uris: [REDIRECT] }, cacheControl: 'max-age=600' })) };
    const { app } = setup({ findOauthClient: known(null), storeOauthMetadataClient, createOauthRequest: opened() }, fetcher);

    const response = await app.request(authorizeUrl({ client_id: METADATA_URL }));

    expect(response.headers.get('Location')).toBe(`/authorize?request=${REQUEST_ID}`);
    expect(fetcher.fetch).toHaveBeenCalledWith(METADATA_URL);
    expect(storeOauthMetadataClient).toHaveBeenCalledWith({ clientId: METADATA_URL, clientName: 'App', redirectUris: [REDIRECT], cacheSeconds: 600 }, NOW);
  });

  it('[api:oauth-metadata] a metadata document that cannot be read, that is not valid, or with no reader is invalid_client on the consent screen', async () => {
    const storeOauthMetadataClient = vi.fn<ApiCore['storeOauthMetadataClient']>();
    const failing: ClientMetadataFetcher = { fetch: () => Promise.resolve({ ok: false }) };
    const invalid: ClientMetadataFetcher = { fetch: () => Promise.resolve({ ok: true, document: { client_id: 'https://other.example/x.json', redirect_uris: [REDIRECT] }, cacheControl: null }) };
    for (const fetcher of [failing, invalid, undefined]) {
      const { app } = setup({ findOauthClient: known(null), storeOauthMetadataClient }, fetcher);
      expect((await app.request(authorizeUrl({ client_id: METADATA_URL }))).headers.get('Location')).toBe('/authorize?error=invalid_client');
    }
    expect(storeOauthMetadataClient).not.toHaveBeenCalled();
  });
});

describe('[api:oauth-metadata] the token and revocation endpoints', () => {
  const tokens: IssuedTokens = { accessToken: ACCESS, refreshToken: REFRESH, expiresIn: 3600, scopes: ['tasks:write', 'docs:write'] };

  it('[api:oauth-metadata] the code gives the two tokens with the scopes of the connection, never cached', async () => {
    const exchangeOauthCode = vi.fn<ApiCore['exchangeOauthCode']>(() => Promise.resolve({ ok: true, tokens }));
    const { app } = setup({ exchangeOauthCode });

    const response = await app.request(
      `${ORIGIN}/oauth/token`,
      form({ grant_type: 'authorization_code', client_id: 'jsc_x', code: 'the-code', code_verifier: 'the-verifier', redirect_uri: REDIRECT, resource: `${ORIGIN}/mcp` }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Pragma')).toBe('no-cache');
    expect(OauthTokenResponse.parse(await response.json())).toEqual({ access_token: ACCESS, token_type: 'Bearer', expires_in: 3600, refresh_token: REFRESH, scope: 'tasks:write docs:write' });
    expect(exchangeOauthCode).toHaveBeenCalledWith({ clientId: 'jsc_x', code: 'the-code', codeVerifier: 'the-verifier', redirectUri: REDIRECT, resource: `${ORIGIN}/mcp` }, NOW);
  });

  it('[api:oauth-metadata] the refresh token rotates; what the core refuses comes out as the OAuth error', async () => {
    const refreshOauthTokens = vi
      .fn<ApiCore['refreshOauthTokens']>()
      .mockResolvedValueOnce({ ok: true, tokens })
      .mockResolvedValueOnce({ ok: false, error: 'invalid_grant' });
    const { app } = setup({ refreshOauthTokens });
    const refresh = () => app.request(`${ORIGIN}/oauth/token`, form({ grant_type: 'refresh_token', client_id: 'jsc_x', refresh_token: REFRESH }));

    expect((await refresh()).status).toBe(200);
    expect(refreshOauthTokens).toHaveBeenCalledWith({ clientId: 'jsc_x', refreshToken: REFRESH, resource: null }, NOW);
    const refused = await refresh();
    expect(refused.status).toBe(400);
    expect(await oauthErrorOf(refused)).toBe('invalid_grant');
  });

  it('[api:oauth-metadata] a missing field, a body that is not a form or an unknown grant is refused without reaching the core', async () => {
    const { app } = setup();
    const token = (init: RequestInit) => app.request(`${ORIGIN}/oauth/token`, init);

    expect(await oauthErrorOf(await token(form({ grant_type: 'authorization_code', client_id: 'jsc_x', code: 'c', code_verifier: 'v' })))).toBe('invalid_request');
    expect(await oauthErrorOf(await token(form({ grant_type: 'authorization_code', code: 'c', code_verifier: 'v', redirect_uri: REDIRECT })))).toBe('invalid_request');
    expect(await oauthErrorOf(await token(form({ grant_type: 'authorization_code', client_id: 'jsc_x', code_verifier: 'v', redirect_uri: REDIRECT })))).toBe('invalid_request');
    expect(await oauthErrorOf(await token(form({ grant_type: 'authorization_code', client_id: 'jsc_x', code: 'c', redirect_uri: REDIRECT })))).toBe('invalid_request');
    expect(await oauthErrorOf(await token(form({ grant_type: 'refresh_token', client_id: 'jsc_x' })))).toBe('invalid_request');
    expect(await oauthErrorOf(await token(form({ grant_type: 'refresh_token', refresh_token: REFRESH })))).toBe('invalid_request');
    expect(await oauthErrorOf(await token(form({ grant_type: 'password' })))).toBe('unsupported_grant_type');
    expect(await oauthErrorOf(await token(form({ grant_type: '' })))).toBe('invalid_request');
    expect(await oauthErrorOf(await token({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ grant_type: 'refresh_token' }) }))).toBe('invalid_request');
    expect(await oauthErrorOf(await token({ method: 'POST', body: 'grant_type=password' }))).toBe('invalid_request');
    expect(await oauthErrorOf(await token({ method: 'POST', body: new TextEncoder().encode('grant_type=password') }))).toBe('invalid_request');
  });

  it('[api:oauth-metadata] a body over 16 KiB is refused', async () => {
    const { app } = setup();
    const response = await app.request(`${ORIGIN}/oauth/token`, form({ grant_type: 'refresh_token', refresh_token: 'x'.repeat(20 * 1024) }));
    expect(response.status).toBe(413);
    expect(await oauthErrorOf(response)).toBe('invalid_request');
  });

  it('[api:oauth-metadata] revoking answers 200 for any token (RFC 7009); without a token it is invalid_request', async () => {
    const revokeOauthToken = vi.fn<ApiCore['revokeOauthToken']>(() => Promise.resolve());
    const { app } = setup({ revokeOauthToken });

    const response = await app.request(`${ORIGIN}/oauth/revoke`, form({ token: REFRESH, token_type_hint: 'refresh_token' }));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
    expect(revokeOauthToken).toHaveBeenCalledWith(REFRESH, NOW);
    expect(await oauthErrorOf(await app.request(`${ORIGIN}/oauth/revoke`, form({})))).toBe('invalid_request');
  });
});
