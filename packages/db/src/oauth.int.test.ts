import { createAgentActor, createUserActor, createWorkspace, expectPostgresRefusal, openTestDb, PG_ERROR, type TestDb } from '@physalis/testing';
import { eq, sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connections, oauthAuthorizationRequests, oauthClients, oauthGrants, oauthTokens } from './schema/index.ts';

let testDb: TestDb;

interface Scope {
  workspaceId: string;
  userId: string;
}

let a: Scope;
let b: Scope;

const hash = () => createHash('sha256').update(randomUUID()).digest('hex');
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

async function createScope(name: string): Promise<Scope> {
  const workspace = await createWorkspace(testDb.db, { name });
  const { user } = await createUserActor(testDb.db, { workspaceId: workspace.id });
  return { workspaceId: workspace.id, userId: user.id };
}

async function insertClient(overrides: Partial<typeof oauthClients.$inferInsert> = {}): Promise<string> {
  const [row] = await testDb.db
    .insert(oauthClients)
    .values({ clientId: `jsc_${randomUUID()}`, kind: 'registered', clientName: 'Claude Code', redirectUris: ['http://127.0.0.1:3000/callback'], ...overrides })
    .returning({ id: oauthClients.id });
  if (row === undefined) throw new Error('client inserted');
  return row.id;
}

async function insertOauthConnection(scope: Scope, clientRef: string): Promise<string> {
  const agent = await createAgentActor(testDb.db, { workspaceId: scope.workspaceId });
  const [row] = await testDb.db
    .insert(connections)
    .values({ workspaceId: scope.workspaceId, agentActorId: agent.id, name: 'Claude Code', kind: 'oauth', oauthClientId: clientRef, scopes: [], createdByUserId: scope.userId })
    .returning({ id: connections.id });
  if (row === undefined) throw new Error('connection inserted');
  return row.id;
}

async function insertGrant(scope: Scope, connectionId: string): Promise<string> {
  const [row] = await testDb.db
    .insert(oauthGrants)
    .values({
      workspaceId: scope.workspaceId,
      connectionId,
      codeHash: hash(),
      codeChallenge: CHALLENGE,
      redirectUri: 'http://127.0.0.1:3000/callback',
      resource: 'http://127.0.0.1:8080/mcp',
      codeExpiresAt: sql`now() + interval '60 seconds'`,
    })
    .returning({ id: oauthGrants.id });
  if (row === undefined) throw new Error('grant inserted');
  return row.id;
}

beforeAll(async () => {
  testDb = await openTestDb();
  a = await createScope('A');
  b = await createScope('B');
});

afterAll(async () => {
  await testDb.dispose();
});

describe('[db:oauth] OAuth clients, requests, grants and tokens', () => {
  it('[db:oauth] a connection of the kind oauth has its client and neither a token hash nor a fixed validity; a token connection has its hash and no client', async () => {
    const client = await insertClient();
    const connectionId = await insertOauthConnection(a, client);
    const [stored] = await testDb.db.select({ kind: connections.kind, tokenHash: connections.tokenHash }).from(connections).where(eq(connections.id, connectionId));
    expect(stored).toEqual({ kind: 'oauth', tokenHash: null });

    const agent = await createAgentActor(testDb.db, { workspaceId: a.workspaceId });
    const base = { workspaceId: a.workspaceId, agentActorId: agent.id, name: 'Connection', scopes: [], createdByUserId: a.userId };
    await expectPostgresRefusal(testDb.db.insert(connections).values({ ...base, kind: 'oauth', tokenHash: hash(), oauthClientId: client }), {
      code: PG_ERROR.checkViolation,
      constraint: 'connections_kind_shape_check',
    });
    await expectPostgresRefusal(testDb.db.insert(connections).values({ ...base, kind: 'oauth' }), {
      code: PG_ERROR.checkViolation,
      constraint: 'connections_kind_shape_check',
    });
    await expectPostgresRefusal(
      testDb.db.insert(connections).values({ ...base, kind: 'oauth', oauthClientId: client, expiresAt: sql`now() + interval '90 days'` }),
      { code: PG_ERROR.checkViolation, constraint: 'connections_kind_shape_check' },
    );
    await expectPostgresRefusal(testDb.db.insert(connections).values({ ...base, kind: 'token' }), {
      code: PG_ERROR.checkViolation,
      constraint: 'connections_kind_shape_check',
    });
    await expectPostgresRefusal(testDb.db.insert(connections).values({ ...base, kind: 'token', tokenHash: hash(), oauthClientId: client }), {
      code: PG_ERROR.checkViolation,
      constraint: 'connections_kind_shape_check',
    });
    await expectPostgresRefusal(testDb.db.insert(connections).values({ ...base, kind: 'app', tokenHash: hash() }), {
      code: PG_ERROR.checkViolation,
      constraint: 'connections_kind_check',
    });
    await expectPostgresRefusal(testDb.db.insert(connections).values({ ...base, kind: 'oauth', oauthClientId: randomUUID() }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'connections_oauth_client_fk',
    });
  });

  it('[db:oauth] a client has a unique id, a known kind, 1 to 10 redirect URIs, and the cache time only when it comes from a metadata document', async () => {
    const clientId = `https://app.example/${randomUUID()}.json`;
    await insertClient({ clientId, kind: 'metadata_document', metadataExpiresAt: new Date(Date.now() + 60 * 60 * 1000) });
    await expectPostgresRefusal(testDb.db.insert(oauthClients).values({ clientId, kind: 'metadata_document', clientName: 'Another', redirectUris: ['http://localhost/cb'], metadataExpiresAt: sql`now()` }), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'oauth_clients_client_id_unique',
    });
    await expectPostgresRefusal(insertClient({ kind: 'metadata_document' }), { code: PG_ERROR.checkViolation, constraint: 'oauth_clients_metadata_check' });
    await expectPostgresRefusal(insertClient({ metadataExpiresAt: new Date() }), { code: PG_ERROR.checkViolation, constraint: 'oauth_clients_metadata_check' });
    await expectPostgresRefusal(insertClient({ kind: 'confidential' }), { code: PG_ERROR.checkViolation, constraint: 'oauth_clients_kind_check' });
    await expectPostgresRefusal(insertClient({ redirectUris: [] }), { code: PG_ERROR.checkViolation, constraint: 'oauth_clients_redirect_uris_check' });
    await expectPostgresRefusal(insertClient({ clientName: ' Claude' }), { code: PG_ERROR.checkViolation, constraint: 'oauth_clients_name_check' });
  });

  it('[db:oauth] a pending request has an S256 challenge, a state, only known scopes and the hash of its browser binding, and goes away with its client', async () => {
    const client = await insertClient();
    const request = {
      clientRef: client,
      redirectUri: 'http://127.0.0.1:3000/callback',
      codeChallenge: CHALLENGE,
      state: 'xyz',
      resource: 'http://127.0.0.1:8080/mcp',
      issuer: 'http://127.0.0.1:8080',
      requestedScopes: ['tasks:write'],
      bindingHash: hash(),
      expiresAt: sql`now() + interval '10 minutes'`,
    };
    const [created] = await testDb.db.insert(oauthAuthorizationRequests).values(request).returning({ id: oauthAuthorizationRequests.id });
    await expectPostgresRefusal(testDb.db.insert(oauthAuthorizationRequests).values({ ...request, codeChallenge: 'plain' }), {
      code: PG_ERROR.checkViolation,
      constraint: 'oauth_authorization_requests_challenge_check',
    });
    await expectPostgresRefusal(testDb.db.insert(oauthAuthorizationRequests).values({ ...request, state: '' }), {
      code: PG_ERROR.checkViolation,
      constraint: 'oauth_authorization_requests_state_check',
    });
    await expectPostgresRefusal(testDb.db.insert(oauthAuthorizationRequests).values({ ...request, requestedScopes: ['tasks:read'] }), {
      code: PG_ERROR.checkViolation,
      constraint: 'oauth_authorization_requests_scopes_check',
    });
    await expectPostgresRefusal(testDb.db.insert(oauthAuthorizationRequests).values({ ...request, bindingHash: 'cookie' }), {
      code: PG_ERROR.checkViolation,
      constraint: 'oauth_authorization_requests_binding_check',
    });
    await expectPostgresRefusal(testDb.db.insert(oauthAuthorizationRequests).values({ ...request, clientRef: randomUUID() }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'oauth_authorization_requests_client_fk',
    });
    await testDb.db.delete(oauthClients).where(eq(oauthClients.id, client));
    expect(await testDb.db.select().from(oauthAuthorizationRequests).where(eq(oauthAuthorizationRequests.id, created?.id ?? ''))).toEqual([]);
  });

  it('[db:oauth] the grant and its tokens stay in the workspace of the connection, one grant per connection, and the hashes are unique', async () => {
    const client = await insertClient();
    const connectionId = await insertOauthConnection(a, client);
    const grantId = await insertGrant(a, connectionId);
    await expectPostgresRefusal(insertGrant(b, connectionId), { code: PG_ERROR.foreignKeyViolation, constraint: 'oauth_grants_connection_fk' });
    await expectPostgresRefusal(insertGrant(a, connectionId), { code: PG_ERROR.uniqueViolation, constraint: 'oauth_grants_connection_unique' });

    const tokenHash = hash();
    const token = { workspaceId: a.workspaceId, grantId, kind: 'access', tokenHash, expiresAt: sql`now() + interval '1 hour'` };
    await testDb.db.insert(oauthTokens).values(token);
    await expectPostgresRefusal(testDb.db.insert(oauthTokens).values({ ...token, kind: 'refresh' }), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'oauth_tokens_token_hash_unique',
    });
    await expectPostgresRefusal(testDb.db.insert(oauthTokens).values({ ...token, tokenHash: hash(), workspaceId: b.workspaceId }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'oauth_tokens_grant_fk',
    });
    await expectPostgresRefusal(testDb.db.insert(oauthTokens).values({ ...token, tokenHash: hash(), kind: 'id_token' }), {
      code: PG_ERROR.checkViolation,
      constraint: 'oauth_tokens_kind_check',
    });
    await expectPostgresRefusal(testDb.db.insert(oauthTokens).values({ ...token, tokenHash: 'not-a-hash' }), {
      code: PG_ERROR.checkViolation,
      constraint: 'oauth_tokens_token_hash_check',
    });
    await expectPostgresRefusal(testDb.db.insert(oauthTokens).values({ ...token, tokenHash: hash(), expiresAt: sql`now() - interval '1 minute'` }), {
      code: PG_ERROR.checkViolation,
      constraint: 'oauth_tokens_expiry_check',
    });

    await testDb.db.delete(connections).where(eq(connections.id, connectionId));
    expect(await testDb.db.select().from(oauthGrants).where(eq(oauthGrants.id, grantId))).toEqual([]);
    expect(await testDb.db.select().from(oauthTokens).where(eq(oauthTokens.tokenHash, tokenHash))).toEqual([]);
  });

  it('[db:oauth] the code hash of a grant is unique and has the sha256 shape', async () => {
    const client = await insertClient();
    const first = await insertOauthConnection(a, client);
    const second = await insertOauthConnection(a, client);
    const codeHash = hash();
    const grant = {
      workspaceId: a.workspaceId,
      codeHash,
      codeChallenge: CHALLENGE,
      redirectUri: 'http://127.0.0.1:3000/callback',
      resource: 'http://127.0.0.1:8080/mcp',
      codeExpiresAt: sql`now() + interval '60 seconds'`,
    };
    await testDb.db.insert(oauthGrants).values({ ...grant, connectionId: first });
    await expectPostgresRefusal(testDb.db.insert(oauthGrants).values({ ...grant, connectionId: second }), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'oauth_grants_code_hash_unique',
    });
    await expectPostgresRefusal(testDb.db.insert(oauthGrants).values({ ...grant, codeHash: 'x', connectionId: second }), {
      code: PG_ERROR.checkViolation,
      constraint: 'oauth_grants_code_hash_check',
    });
  });
});
