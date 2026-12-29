import { activity, oauthAuthorizationRequests, oauthClients, oauthGrants, oauthTokens } from '@physalis/db';
import { createCoreFixture, createSpace, createUserActor, grantAgentSession, issueConnection, openTestDb, removeWorkspaceMember, type CoreFixture, type TestDb } from '@physalis/testing';
import type { ConnectionScope } from '@physalis/contracts';
import { and, eq } from 'drizzle-orm';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Core } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import type { IssuedOauthTokens, OauthTokenOutcome } from '../domain/results.ts';

const anyString: unknown = expect.any(String);
const anything: unknown = expect.anything();
const clientIdText: unknown = expect.stringMatching(/^jsc_[A-Za-z0-9_-]{32}$/);
const accessTokenText: unknown = expect.stringMatching(/^psa_[A-Za-z0-9_-]{43}$/);
const refreshTokenText: unknown = expect.stringMatching(/^psr_[A-Za-z0-9_-]{43}$/);

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the OAuth');
});

const NOW = new Date('2026-12-18T12:00:00.000Z');
const SECOND = 1000;
const DAY = 24 * 60 * 60 * SECOND;
const later = (ms: number) => new Date(NOW.getTime() + ms);
const ISSUER = 'http://127.0.0.1:8080';
const RESOURCE = 'http://127.0.0.1:8080/mcp';
const REDIRECT = 'http://127.0.0.1:33418/callback';

const secret = () => randomBytes(32).toString('base64url');
const challengeOf = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused with a domain error');
}

function tokensOf(outcome: OauthTokenOutcome): IssuedOauthTokens {
  if (!outcome.ok) throw new Error(`expected tokens, got ${outcome.error}`);
  return outcome.tokens;
}

function paramsOf(url: string): URLSearchParams {
  return new URL(url).searchParams;
}

async function registered(name = 'Claude Code', redirectUris: readonly string[] = [REDIRECT], now = NOW) {
  return core.registerOauthClient({ clientName: name, redirectUris }, now);
}

interface Opened {
  readonly requestId: string;
  readonly binding: string;
  readonly verifier: string;
  readonly clientId: string;
  readonly state: string;
}

async function openRequest(options: { readonly clientId?: string; readonly scopes?: readonly ConnectionScope[]; readonly now?: Date } = {}): Promise<Opened> {
  const now = options.now ?? NOW;
  const clientId = options.clientId ?? (await registered()).clientId;
  const client = await core.findOauthClient(clientId, now);
  if (client === null) throw new Error('the client exists');
  const verifier = secret();
  const binding = secret();
  const state = secret();
  const requestId = await core.createOauthRequest(
    { clientRef: client.ref, redirectUri: REDIRECT, codeChallenge: challengeOf(verifier), state, resource: RESOURCE, issuer: ISSUER, requestedScopes: options.scopes ?? [], browserBinding: binding },
    now,
  );
  return { requestId, binding, verifier, clientId, state };
}

async function approved(options: { readonly scopes?: readonly ConnectionScope[]; readonly now?: Date; readonly ctx?: { workspaceId: string; actorId: string } } = {}) {
  const now = options.now ?? NOW;
  const opened = await openRequest({ now });
  const result = await core.approveOauthRequest(
    options.ctx ?? fx.ctx,
    opened.requestId,
    opened.binding,
    { name: 'Claude Code', scopes: [...(options.scopes ?? ['tasks:write'])], places: [{ kind: 'space', id: fx.spaceId }] },
    randomUUID(),
    now,
  );
  if (result.replayed) throw new Error('a first approval is not a repetition');
  const code = paramsOf(result.response.redirectTo).get('code') ?? '';
  return { ...opened, code, connection: result.response.connection, redirectTo: result.response.redirectTo };
}

async function exchanged(options: { readonly now?: Date } = {}) {
  const grant = await approved(options);
  const tokens = tokensOf(
    await core.exchangeOauthCode({ clientId: grant.clientId, code: grant.code, codeVerifier: grant.verifier, redirectUri: REDIRECT, resource: RESOURCE }, options.now ?? NOW),
  );
  return { ...grant, tokens };
}

const tokenRows = (grantConnectionId: string) =>
  testDb.db
    .select({ kind: oauthTokens.kind, revokedAt: oauthTokens.revokedAt, usedAt: oauthTokens.usedAt })
    .from(oauthTokens)
    .innerJoin(oauthGrants, and(eq(oauthGrants.workspaceId, oauthTokens.workspaceId), eq(oauthGrants.id, oauthTokens.grantId)))
    .where(eq(oauthGrants.connectionId, grantConnectionId));

describe('[core:oauth-grant] clients, requests, approval and the code', () => {
  it('[core:oauth-grant] registering gives a jsc_ id; a registered client that never got an approval goes away after 24 hours, one approved stays', async () => {
    const stale = await registered('Old', [REDIRECT], later(-25 * 60 * 60 * SECOND));
    const kept = await registered('Approved', [REDIRECT], later(-25 * 60 * 60 * SECOND));
    await testDb.db.update(oauthClients).set({ authorizedAt: later(-24 * 60 * 60 * SECOND) }).where(eq(oauthClients.clientId, kept.clientId));
    expect(await core.findOauthClient(stale.clientId, NOW)).not.toBeNull();

    const fresh = await registered('Claude Code', [REDIRECT, 'https://app.example.com/cb']);

    expect(fresh).toEqual({ clientId: clientIdText, clientName: 'Claude Code', redirectUris: [REDIRECT, 'https://app.example.com/cb'], issuedAt: NOW });
    expect(await core.findOauthClient(stale.clientId, NOW)).toBeNull();
    expect(await core.findOauthClient(kept.clientId, NOW)).toMatchObject({ clientName: 'Approved' });
    expect(await core.findOauthClient(fresh.clientId, NOW)).toEqual({ ref: anyString, clientId: fresh.clientId, clientName: 'Claude Code', redirectUris: fresh.redirectUris });
    expect(await core.findOauthClient('jsc_unknown', NOW)).toBeNull();
  });

  it('[core:oauth-grant] a metadata document is cached for its seconds, then read again; storing again updates the same row', async () => {
    const clientId = `https://client.example.com/${randomUUID()}/metadata.json`;
    const first = await core.storeOauthMetadataClient({ clientId, clientName: 'App', redirectUris: [REDIRECT], cacheSeconds: 60 }, NOW);

    expect(await core.findOauthClient(clientId, later(59 * SECOND))).toEqual(first);
    expect(await core.findOauthClient(clientId, later(60 * SECOND))).toBeNull();

    const second = await core.storeOauthMetadataClient({ clientId, clientName: 'A new app', redirectUris: ['https://client.example.com/cb'], cacheSeconds: 3600 }, later(61 * SECOND));
    expect(second).toEqual({ ref: first.ref, clientId, clientName: 'A new app', redirectUris: ['https://client.example.com/cb'] });
    expect(await core.findOauthClient(clientId, later(120 * SECOND))).toEqual(second);
  });

  it('[core:oauth-grant] the consent screen reads the request only in the browser that opened it and before it expires; the expired ones go away with the next request', async () => {
    const opened = await openRequest({ scopes: ['tasks:write', 'docs:write'] });

    expect(await core.getOauthRequest(fx.ctx, opened.requestId, opened.binding, NOW)).toEqual({
      id: opened.requestId,
      client: { name: 'Claude Code', redirectHost: '127.0.0.1', local: true },
      requestedScopes: ['tasks:write', 'docs:write'],
      expiresAt: later(10 * 60 * SECOND).toISOString(),
    });
    const notFound = { kind: 'not_found', resource: 'oauth_request' };
    expect(await domainErrorOf(core.getOauthRequest(fx.ctx, opened.requestId, secret(), NOW))).toEqual(notFound);
    expect(await domainErrorOf(core.getOauthRequest(fx.ctx, opened.requestId, opened.binding, later(10 * 60 * SECOND)))).toEqual(notFound);
    expect(await domainErrorOf(core.getOauthRequest(fx.ctx, randomUUID(), opened.binding, NOW))).toEqual(notFound);
    expect(await domainErrorOf(core.getOauthRequest(fx.ctx, 'not-a-uuid', opened.binding, NOW))).toEqual(notFound);

    await openRequest({ now: later(11 * 60 * SECOND) });
    const left = await testDb.db.select({ id: oauthAuthorizationRequests.id }).from(oauthAuthorizationRequests).where(eq(oauthAuthorizationRequests.id, opened.requestId));
    expect(left).toEqual([]);
  });

  it('[core:oauth-grant] a request for a resource that is not this server is a validation', async () => {
    const client = await core.findOauthClient((await registered()).clientId, NOW);
    if (client === null) throw new Error('the client exists');
    const request = { clientRef: client.ref, redirectUri: REDIRECT, codeChallenge: challengeOf(secret()), state: 's', resource: 'https://other.example.com/api', issuer: ISSUER, requestedScopes: [], browserBinding: secret() };

    expect(await domainErrorOf(core.createOauthRequest(request, NOW))).toEqual({ kind: 'validation', issues: [{ path: ['resource'], code: 'invalid_target' }] });
  });

  it('[core:oauth-grant] approving creates the oauth connection with its client, places and scopes, a code with the state and the issuer, and the activity without secrets; repeating returns only the connection', async () => {
    const opened = await openRequest();
    const key = randomUUID();
    const input = { name: '  Claude Code  ', scopes: ['docs:write' as const, 'tasks:write' as const], places: [{ kind: 'space' as const, id: fx.spaceId }] };

    const first = await core.approveOauthRequest(fx.ctx, opened.requestId, opened.binding, input, key, NOW);
    if (first.replayed) throw new Error('first approval');
    const target = new URL(first.response.redirectTo);
    expect(`${target.origin}${target.pathname}`).toBe(REDIRECT);
    expect(target.searchParams.get('code')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(target.searchParams.get('state')).toBe(opened.state);
    expect(target.searchParams.get('iss')).toBe(ISSUER);
    expect(first.response.connection).toMatchObject({
      name: 'Claude Code',
      kind: 'oauth',
      client: { name: 'Claude Code', redirectHost: '127.0.0.1' },
      scopes: ['tasks:write', 'docs:write'],
      places: [{ kind: 'space', id: fx.spaceId }],
      expiresAt: null,
      revokedAt: null,
    });

    const replay = await core.approveOauthRequest(fx.ctx, opened.requestId, opened.binding, input, key, later(SECOND));
    expect(replay).toEqual({ response: { connection: first.response.connection }, replayed: true });

    const listed = await core.listConnections(fx.ctx, NOW);
    expect(listed.map((connection) => connection.id)).toContain(first.response.connection.id);
    const [logged] = await testDb.db
      .select({ operation: activity.operation, after: activity.after })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'approve_oauth_request')));
    expect(logged?.after).toMatchObject({ id: first.response.connection.id, kind: 'oauth' });
    const code = target.searchParams.get('code') ?? '';
    expect(JSON.stringify(logged)).not.toContain(code);
    expect(JSON.stringify(logged)).not.toContain(opened.state);
    const [client] = await testDb.db.select({ authorizedAt: oauthClients.authorizedAt }).from(oauthClients).where(eq(oauthClients.clientId, opened.clientId));
    expect(client?.authorizedAt).toEqual(NOW);
    expect(await domainErrorOf(core.getOauthRequest(fx.ctx, opened.requestId, opened.binding, NOW))).toEqual({ kind: 'not_found', resource: 'oauth_request' });
  });

  it('[core:oauth-grant] refusing sends access_denied with the state; repeating returns no address; a refused request no longer exists', async () => {
    const opened = await openRequest();
    const key = randomUUID();

    const first = await core.denyOauthRequest(fx.ctx, opened.requestId, opened.binding, key, NOW);
    expect(first.replayed).toBe(false);
    const target = paramsOf(first.response.redirectTo ?? '');
    expect(Object.fromEntries(target)).toEqual({ error: 'access_denied', state: opened.state, iss: ISSUER });

    expect(await core.denyOauthRequest(fx.ctx, opened.requestId, opened.binding, key, NOW)).toEqual({ response: { redirectTo: null }, replayed: true });
    expect(await domainErrorOf(core.denyOauthRequest(fx.ctx, opened.requestId, opened.binding, randomUUID(), NOW))).toEqual({ kind: 'not_found', resource: 'oauth_request' });
  });

  it('[core:oauth-grant] only the person approves: an agent is forbidden; an approval in another browser is not_found', async () => {
    const opened = await openRequest();
    const agent = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const input = { name: 'App', scopes: [], places: [{ kind: 'workspace' as const }] };

    expect(await domainErrorOf(core.approveOauthRequest(agent.ctx, opened.requestId, opened.binding, input, randomUUID(), NOW))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.getOauthRequest(agent.ctx, opened.requestId, opened.binding, NOW))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.approveOauthRequest(fx.ctx, opened.requestId, secret(), input, randomUUID(), NOW))).toEqual({ kind: 'not_found', resource: 'oauth_request' });
  });

  it('[core:oauth-grant] the code holds once for its client, redirect URI and verifier, for 60 seconds; every failure is invalid_grant and spends it', async () => {
    const exchange = (grant: Awaited<ReturnType<typeof approved>>, change: Partial<{ clientId: string; codeVerifier: string; redirectUri: string; resource: string | null }>, now = NOW) =>
      core.exchangeOauthCode({ clientId: grant.clientId, code: grant.code, codeVerifier: grant.verifier, redirectUri: REDIRECT, resource: RESOURCE, ...change }, now);
    const refused = { ok: false, error: 'invalid_grant' };

    const expired = await approved();
    expect(await exchange(expired, {}, later(60 * SECOND))).toEqual(refused);
    const otherClient = await approved();
    expect(await exchange(otherClient, { clientId: (await registered()).clientId })).toEqual(refused);
    const otherRedirect = await approved();
    expect(await exchange(otherRedirect, { redirectUri: 'http://127.0.0.1:9999/callback' })).toEqual(refused);
    const wrongVerifier = await approved();
    expect(await exchange(wrongVerifier, { codeVerifier: secret() })).toEqual(refused);
    expect(await exchange(wrongVerifier, {})).toEqual(refused);
    const otherResource = await approved();
    expect(await exchange(otherResource, { resource: 'http://127.0.0.1:8080/other' })).toEqual({ ok: false, error: 'invalid_target' });
    expect(await core.exchangeOauthCode({ clientId: 'x', code: secret(), codeVerifier: secret(), redirectUri: REDIRECT, resource: null }, NOW)).toEqual(refused);

    const revoked = await approved();
    await core.revokeConnection(fx.ctx, revoked.connection.id, randomUUID(), NOW);
    expect(await exchange(revoked, {})).toEqual(refused);

    const good = await approved();
    const tokens = tokensOf(await exchange(good, { resource: null }, later(59 * SECOND)));
    expect(tokens).toEqual({ accessToken: accessTokenText, refreshToken: refreshTokenText, expiresIn: 3600, scopes: ['tasks:write'] });
  });

  it('[core:oauth-grant] a code used again revokes the tokens issued with it', async () => {
    const grant = await exchanged();
    expect(await core.authenticateOauthAccessToken(grant.tokens.accessToken, RESOURCE, NOW)).not.toBeNull();

    const reuse = await core.exchangeOauthCode({ clientId: grant.clientId, code: grant.code, codeVerifier: grant.verifier, redirectUri: REDIRECT, resource: RESOURCE }, later(SECOND));

    expect(reuse).toEqual({ ok: false, error: 'invalid_grant' });
    expect(await core.authenticateOauthAccessToken(grant.tokens.accessToken, RESOURCE, later(SECOND))).toBeNull();
    expect((await tokenRows(grant.connection.id)).every((row) => row.revokedAt !== null)).toBe(true);
  });
});

describe('[core:oauth-tokens] the access token, the rotation and the revocation', () => {
  it('[core:oauth-tokens] the access token authenticates the oauth connection for its resource, the loopback names being the same server, for an hour', async () => {
    const grant = await exchanged();
    const auth = { workspaceId: fx.workspaceId, actorId: grant.connection.agent.id, connectionId: grant.connection.id };

    expect(await core.authenticateOauthAccessToken(grant.tokens.accessToken, RESOURCE, NOW)).toEqual(auth);
    expect(await core.authenticateOauthAccessToken(grant.tokens.accessToken, 'http://localhost:8080/mcp', NOW)).toEqual(auth);
    expect(await core.authenticateOauthAccessToken(grant.tokens.accessToken, 'http://127.0.0.1:9090/mcp', NOW)).toBeNull();
    expect(await core.authenticateOauthAccessToken(grant.tokens.accessToken, RESOURCE, later(3600 * SECOND))).toBeNull();
    expect(await core.authenticateOauthAccessToken(grant.tokens.refreshToken, RESOURCE, NOW)).toBeNull();
    expect(await core.authenticateOauthAccessToken(`psa_${secret()}`, RESOURCE, NOW)).toBeNull();
    expect(await core.authenticateMcpToken(grant.tokens.accessToken, NOW)).toBeNull();
  });

  it('[core:oauth-tokens] the last use is recorded at most once a minute', async () => {
    const grant = await exchanged();
    const lastUsed = async () => (await core.getConnection(fx.ctx, grant.connection.id, NOW)).lastUsedAt;

    await core.authenticateOauthAccessToken(grant.tokens.accessToken, RESOURCE, later(10 * SECOND));
    expect(await lastUsed()).toBe(later(10 * SECOND).toISOString());
    await core.authenticateOauthAccessToken(grant.tokens.accessToken, RESOURCE, later(69 * SECOND));
    expect(await lastUsed()).toBe(later(10 * SECOND).toISOString());
    await core.authenticateOauthAccessToken(grant.tokens.accessToken, RESOURCE, later(70 * SECOND));
    expect(await lastUsed()).toBe(later(70 * SECOND).toISOString());
  });

  it('[core:oauth-tokens] the refresh token rotates: a new pair, the old refresh used, and the old one used again revokes the family', async () => {
    const grant = await exchanged();
    const refresh = (refreshToken: string, now: Date, change: Partial<{ clientId: string; resource: string | null }> = {}) =>
      core.refreshOauthTokens({ clientId: grant.clientId, refreshToken, resource: RESOURCE, ...change }, now);

    const second = tokensOf(await refresh(grant.tokens.refreshToken, later(DAY), { resource: null }));
    expect(second.refreshToken).not.toBe(grant.tokens.refreshToken);
    expect(await core.authenticateOauthAccessToken(second.accessToken, RESOURCE, later(DAY))).not.toBeNull();

    expect(await refresh(grant.tokens.refreshToken, later(DAY + SECOND))).toEqual({ ok: false, error: 'invalid_grant' });
    expect(await core.authenticateOauthAccessToken(second.accessToken, RESOURCE, later(DAY + SECOND))).toBeNull();
    expect(await refresh(second.refreshToken, later(DAY + 2 * SECOND))).toEqual({ ok: false, error: 'invalid_grant' });
  });

  it('[core:oauth-tokens] the refresh is refused for another client, another resource, after 90 idle days, outside the format and for a connection that no longer works', async () => {
    const grant = await exchanged();
    const refresh = (change: Partial<{ clientId: string; refreshToken: string; resource: string | null }>, now = NOW) =>
      core.refreshOauthTokens({ clientId: grant.clientId, refreshToken: grant.tokens.refreshToken, resource: RESOURCE, ...change }, now);

    expect(await refresh({ clientId: 'jsc_other' })).toEqual({ ok: false, error: 'invalid_grant' });
    expect(await refresh({ resource: 'https://other.example.com/mcp' })).toEqual({ ok: false, error: 'invalid_target' });
    expect(await refresh({}, later(90 * DAY))).toEqual({ ok: false, error: 'invalid_grant' });
    expect(await refresh({ refreshToken: 'psp_nope' })).toEqual({ ok: false, error: 'invalid_grant' });
    expect(await refresh({ refreshToken: `psr_${secret()}` })).toEqual({ ok: false, error: 'invalid_grant' });

    const { user, actor } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Person who leaves' });
    const hers = await approved({ ctx: { workspaceId: fx.workspaceId, actorId: actor.id } });
    const hersTokens = tokensOf(
      await core.exchangeOauthCode({ clientId: hers.clientId, code: hers.code, codeVerifier: hers.verifier, redirectUri: REDIRECT, resource: RESOURCE }, NOW),
    );
    await removeWorkspaceMember(testDb.db, fx.workspaceId, user.id);
    expect(await core.refreshOauthTokens({ clientId: hers.clientId, refreshToken: hersTokens.refreshToken, resource: null }, NOW)).toEqual({ ok: false, error: 'invalid_grant' });
    expect(await core.authenticateOauthAccessToken(hersTokens.accessToken, RESOURCE, NOW)).toBeNull();
  });

  it('[core:oauth-tokens] revoking a refresh token revokes the family; an access token only itself; an unknown text changes nothing', async () => {
    const family = await exchanged();
    await core.revokeOauthToken(family.tokens.refreshToken, NOW);
    expect(await core.authenticateOauthAccessToken(family.tokens.accessToken, RESOURCE, NOW)).toBeNull();
    expect(await core.refreshOauthTokens({ clientId: family.clientId, refreshToken: family.tokens.refreshToken, resource: null }, NOW)).toEqual({ ok: false, error: 'invalid_grant' });

    const single = await exchanged();
    await core.revokeOauthToken(single.tokens.accessToken, NOW);
    await core.revokeOauthToken(single.tokens.accessToken, later(SECOND));
    expect(await core.authenticateOauthAccessToken(single.tokens.accessToken, RESOURCE, NOW)).toBeNull();
    expect((await core.refreshOauthTokens({ clientId: single.clientId, refreshToken: single.tokens.refreshToken, resource: null }, NOW)).ok).toBe(true);

    await expect(core.revokeOauthToken('anything', NOW)).resolves.toBeUndefined();
    await expect(core.revokeOauthToken(`psa_${secret()}`, NOW)).resolves.toBeUndefined();
  });

  it('[core:oauth-tokens] revoking the oauth connection revokes its tokens in the same transaction; revoking a token connection touches no OAuth token', async () => {
    const grant = await exchanged();
    await core.revokeConnection(fx.ctx, grant.connection.id, randomUUID(), later(SECOND));

    expect(await core.authenticateOauthAccessToken(grant.tokens.accessToken, RESOURCE, later(2 * SECOND))).toBeNull();
    expect((await tokenRows(grant.connection.id)).map((row) => row.revokedAt)).toEqual([later(SECOND), later(SECOND)]);

    const { connection } = await issueConnection(core, fx.ctx, { name: 'Token', scopes: [], places: [{ kind: 'workspace' }] }, NOW);
    const revoked = await core.revokeConnection(fx.ctx, connection.id, randomUUID(), NOW);
    expect(revoked.response.revokedAt).toBe(NOW.toISOString());
  });

  it('[core:oauth-tokens] the places of the oauth connection are canonical and its scopes give the access the agent writes with', async () => {
    const otherSpace = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Another space' });
    const grant = await approved({ scopes: ['tasks:write', 'structure:write'] });

    expect(grant.connection.places).toEqual([{ kind: 'space', id: fx.spaceId, path: anything }]);
    expect(JSON.stringify(grant.connection.places)).not.toContain(otherSpace.id);
    expect(grant.connection.scopes).toEqual(['tasks:write', 'structure:write']);
  });
});
