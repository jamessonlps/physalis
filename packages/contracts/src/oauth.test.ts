import { describe, expect, it } from 'vitest';
import {
  ApproveOauthRequestInput,
  ApproveOauthRequestResponse,
  AuthorizeScreenError,
  CONNECTION_KINDS,
  CONNECTION_SCOPES,
  ConnectionSummary,
  DenyOauthRequestResponse,
  MCP_TOKEN_PATTERN,
  OAUTH_ACCESS_TOKEN_PATTERN,
  OAUTH_ACCESS_TOKEN_PREFIX,
  OAUTH_ACCESS_TOKEN_SECONDS,
  OAUTH_CODE_SECONDS,
  OAUTH_REFRESH_IDLE_DAYS,
  OAUTH_REFRESH_TOKEN_PATTERN,
  OAUTH_REFRESH_TOKEN_PREFIX,
  OAUTH_REQUEST_MINUTES,
  OAUTH_SCOPES,
  OAUTH_UNUSED_CLIENT_HOURS,
  OauthClientMetadataDocument,
  OauthErrorResponse,
  OauthRegistrationRequest,
  OauthRegistrationResponse,
  OauthRequestView,
  OauthTokenResponse,
  scopeParamOf,
  scopesOfParam,
  StoredApproveOauthRequestResponse,
  StoredDenyOauthRequestResponse,
} from './index.ts';

const ID = '019a0000-0000-7000-8000-000000004301';
const OTHER = '019a0000-0000-7000-8000-000000004302';
const AT = '2026-12-18T12:00:00.000Z';
const ACCESS = `psa_${'a'.repeat(43)}`;
const REFRESH = `psr_${'r'.repeat(43)}`;
const PERSONAL = `psp_${'p'.repeat(43)}`;

const oauthConnection = {
  id: ID,
  name: 'Claude Code',
  kind: 'oauth',
  client: { name: 'Claude Code', redirectHost: '127.0.0.1:43123' },
  agent: { id: OTHER, name: 'Claude Code' },
  createdBy: { id: ID, name: 'Dev' },
  scopes: ['tasks:write'],
  places: [{ kind: 'space', id: ID, path: ['Work'] }],
  createdAt: AT,
  lastUsedAt: null,
  expiresAt: null,
  revokedAt: null,
  openPeriod: null,
};

describe('[contracts:oauth] OAuth tokens, scopes and the oauth connection', () => {
  it('[contracts:oauth] the oauth kind exists next to the token, and the scopes offered are the five write scopes', () => {
    expect(CONNECTION_KINDS).toEqual(['token', 'oauth']);
    expect(OAUTH_SCOPES).toEqual(CONNECTION_SCOPES);
    expect(ConnectionSummary.parse(oauthConnection).client).toEqual({ name: 'Claude Code', redirectHost: '127.0.0.1:43123' });
    expect(ConnectionSummary.parse({ ...oauthConnection, kind: 'token', client: null }).client).toBeNull();
    expect(ConnectionSummary.safeParse({ ...oauthConnection, kind: 'app' }).success).toBe(false);
    const withoutClient = Object.fromEntries(Object.entries(oauthConnection).filter(([key]) => key !== 'client'));
    expect(ConnectionSummary.safeParse(withoutClient).success).toBe(false);
  });

  it('[contracts:oauth] the access and refresh tokens have their own prefixes and never pass for each other or for the personal token', () => {
    expect(OAUTH_ACCESS_TOKEN_PREFIX).toBe('psa_');
    expect(OAUTH_REFRESH_TOKEN_PREFIX).toBe('psr_');
    expect(OAUTH_ACCESS_TOKEN_PATTERN.test(ACCESS)).toBe(true);
    expect(OAUTH_REFRESH_TOKEN_PATTERN.test(REFRESH)).toBe(true);
    expect(OAUTH_ACCESS_TOKEN_PATTERN.test(REFRESH)).toBe(false);
    expect(OAUTH_REFRESH_TOKEN_PATTERN.test(ACCESS)).toBe(false);
    expect(OAUTH_ACCESS_TOKEN_PATTERN.test(PERSONAL)).toBe(false);
    expect(OAUTH_REFRESH_TOKEN_PATTERN.test(PERSONAL)).toBe(false);
    expect(MCP_TOKEN_PATTERN.test(ACCESS)).toBe(false);
    expect(OAUTH_ACCESS_TOKEN_PATTERN.test(`psa_${'a'.repeat(42)}`)).toBe(false);
    expect(OAUTH_ACCESS_TOKEN_PATTERN.test(`psa_${'a'.repeat(42)}+`)).toBe(false);
  });

  it('[contracts:oauth] the lifetimes: one hour of access, 90 idle days of refresh, a one-minute code, a ten-minute request and 24 hours for an unused client', () => {
    expect(OAUTH_ACCESS_TOKEN_SECONDS).toBe(3600);
    expect(OAUTH_REFRESH_IDLE_DAYS).toBe(90);
    expect(OAUTH_CODE_SECONDS).toBe(60);
    expect(OAUTH_REQUEST_MINUTES).toBe(10);
    expect(OAUTH_UNUSED_CLIENT_HOURS).toBe(24);
  });

  it('[contracts:oauth] the scope parameter keeps only the known scopes, in the contract order and without repetition', () => {
    expect(scopesOfParam('docs:write tasks:write offline_access tasks:write')).toEqual(['tasks:write', 'docs:write']);
    expect(scopesOfParam('  ')).toEqual([]);
    expect(scopesOfParam(undefined)).toEqual([]);
    expect(scopesOfParam(null)).toEqual([]);
    expect(scopeParamOf(['tasks:write', 'docs:archive'])).toBe('tasks:write docs:archive');
    expect(scopeParamOf([])).toBe('');
  });

  it('[contracts:oauth] the registration accepts only a public client with redirect URIs, and the response has no secret', () => {
    expect(OauthRegistrationRequest.parse({ redirect_uris: ['http://127.0.0.1:3000/callback'], client_name: 'Claude Code', extra: 1 }).client_name).toBe('Claude Code');
    expect(OauthRegistrationRequest.safeParse({ redirect_uris: [] }).success).toBe(false);
    expect(OauthRegistrationRequest.safeParse({ redirect_uris: Array.from({ length: 11 }, (_, index) => `http://127.0.0.1/cb${String(index)}`) }).success).toBe(false);
    expect(OauthRegistrationRequest.safeParse({ redirect_uris: ['http://127.0.0.1/cb'], token_endpoint_auth_method: 'client_secret_basic' }).success).toBe(false);
    expect(OauthRegistrationRequest.safeParse({ redirect_uris: ['http://127.0.0.1/cb'], grant_types: ['client_credentials'] }).success).toBe(false);
    const response = OauthRegistrationResponse.parse({
      client_id: 'jsc_abc',
      client_id_issued_at: 1,
      client_name: 'Claude Code',
      redirect_uris: ['http://127.0.0.1:3000/callback'],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      client_secret: 'never',
    });
    expect(Object.keys(response)).not.toContain('client_secret');
    expect(OauthClientMetadataDocument.safeParse({ client_id: 'https://app.example/client.json', redirect_uris: ['http://localhost/cb'] }).success).toBe(true);
    expect(OauthClientMetadataDocument.safeParse({ client_id: 'https://app.example/client.json' }).success).toBe(false);
  });

  it('[contracts:oauth] the token response carries the two prefixed tokens, and an error carries a known code', () => {
    const tokens = { access_token: ACCESS, token_type: 'Bearer', expires_in: 3600, refresh_token: REFRESH, scope: 'tasks:write' };
    expect(OauthTokenResponse.parse(tokens)).toEqual(tokens);
    expect(OauthTokenResponse.safeParse({ ...tokens, access_token: PERSONAL }).success).toBe(false);
    expect(OauthTokenResponse.safeParse({ ...tokens, refresh_token: ACCESS }).success).toBe(false);
    expect(OauthErrorResponse.parse({ error: 'invalid_grant' })).toEqual({ error: 'invalid_grant' });
    expect(OauthErrorResponse.safeParse({ error: 'server_on_fire' }).success).toBe(false);
  });

  it('[contracts:oauth] the consent screen reads the request, approves with name, scopes and places, and the stored answers never keep the return address', () => {
    expect(OauthRequestView.parse({ id: ID, client: { name: 'Claude Code', redirectHost: 'localhost:5000', local: true }, requestedScopes: ['tasks:write'], expiresAt: AT }).client.local).toBe(true);
    expect(ApproveOauthRequestInput.parse({ name: 'Claude Code', scopes: [], places: [{ kind: 'workspace' }] }).scopes).toEqual([]);
    expect(ApproveOauthRequestInput.safeParse({ name: 'Claude Code', scopes: [], places: [] }).success).toBe(false);
    const fresh = { redirectTo: 'http://127.0.0.1:43123/callback?code=x&state=y&iss=http%3A%2F%2F127.0.0.1%3A8080', connection: oauthConnection };
    expect(ApproveOauthRequestResponse.parse(fresh).redirectTo).toBe(fresh.redirectTo);
    expect(ApproveOauthRequestResponse.parse({ connection: oauthConnection }).redirectTo).toBeUndefined();
    expect(StoredApproveOauthRequestResponse.safeParse(fresh).success).toBe(false);
    expect(StoredApproveOauthRequestResponse.safeParse({ connection: oauthConnection }).success).toBe(true);
    expect(DenyOauthRequestResponse.parse({ redirectTo: null }).redirectTo).toBeNull();
    expect(StoredDenyOauthRequestResponse.safeParse({ denied: true, redirectTo: 'http://127.0.0.1/cb' }).success).toBe(false);
    expect(AuthorizeScreenError.options).toEqual(['request_expired', 'invalid_client', 'invalid_request']);
  });
});
