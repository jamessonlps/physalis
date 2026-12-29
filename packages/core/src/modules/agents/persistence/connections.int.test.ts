import { actors, connectionPlaces } from '@physalis/db';
import {
  connectionRows,
  createCoreFixture,
  createFolder,
  createList,
  createSpace,
  createUserActor,
  grantAgentSession,
  issueConnection,
  openTestDb,
  removeWorkspaceMember,
  revokeToken,
  TEST_USER_PASSWORD,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import type { CreateConnectionInput } from '@physalis/contracts';
import { and, eq } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Core } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;
let other: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for connections');
  other = await createCoreFixture(testDb.db, 'Another workspace');
});

const NOW = new Date('2026-11-08T12:00:00.000Z');
const later = (ms: number) => new Date(NOW.getTime() + ms);
const SECOND = 1000;
const DAY = 24 * 60 * 60 * SECOND;

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused with a domain error');
}

function newConnection(input: Partial<CreateConnectionInput> = {}, now = NOW, ctx: { workspaceId: string; actorId: string } = fx.ctx) {
  return issueConnection(core, ctx, { name: 'Claude Code', scopes: ['tasks:write'], places: [{ kind: 'workspace' }], ...input }, now);
}

const agentsNamed = async (workspaceId: string, name: string) =>
  testDb.db
    .select({ id: actors.id })
    .from(actors)
    .where(and(eq(actors.workspaceId, workspaceId), eq(actors.kind, 'agent'), eq(actors.name, name)));

describe('[core:connections-crud] the person creates, lists, edits and revokes connections', () => {
  it('[core:connections-crud] creating gives the psp_ text once, a new agent actor named after the connection, the scopes in order, the places with their paths and 90 days of validity', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Clients' });
    const { token, connection } = await newConnection({ scopes: ['docs:write', 'tasks:write'], places: [{ kind: 'folder', id: folder.id }, { kind: 'list', id: fx.listId }] });

    expect(token).toMatch(/^psp_[A-Za-z0-9_-]{43}$/);
    expect(connection).toMatchObject({
      name: 'Claude Code',
      kind: 'token',
      client: null,
      agent: { name: 'Claude Code' },
      scopes: ['tasks:write', 'docs:write'],
      createdAt: NOW.toISOString(),
      lastUsedAt: null,
      expiresAt: later(90 * DAY).toISOString(),
      revokedAt: null,
      openPeriod: null,
    });
    expect(connection.places.map((place) => place.kind)).toEqual(['folder', 'list']);
    expect(connection.places[0]).toMatchObject({ kind: 'folder', id: folder.id, path: [expect.any(String), 'Clients'] });
    expect(connection.agent.id).not.toBe(fx.agentActorId);
    expect(await core.authenticateMcpToken(token, NOW)).toEqual({ workspaceId: fx.workspaceId, actorId: connection.agent.id, connectionId: connection.id });
  });

  it('[core:connections-crud] two connections with the same name get two agents; with no validity the connection never expires', async () => {
    const first = await newConnection({ name: 'Codex' });
    const second = await newConnection({ name: 'Codex', expiresInDays: null });

    expect(first.connection.agent.id).not.toBe(second.connection.agent.id);
    expect(await agentsNamed(fx.workspaceId, 'Codex')).toHaveLength(2);
    expect(second.connection.expiresAt).toBeNull();
    expect(await core.authenticateMcpToken(second.token, later(3650 * DAY))).not.toBeNull();
  });

  it('[core:connections-crud] the places are kept canonical: a place inside another leaves and the whole workspace absorbs the rest', async () => {
    const second = await createSpace(testDb.db, { workspaceId: fx.workspaceId });
    const narrowed = await newConnection({ places: [{ kind: 'list', id: fx.listId }, { kind: 'space', id: fx.spaceId }, { kind: 'space', id: second.id }] });
    const whole = await newConnection({ places: [{ kind: 'space', id: fx.spaceId }, { kind: 'workspace' }] });

    expect(narrowed.connection.places.map((place) => ('id' in place ? place.id : 'workspace'))).toEqual([fx.spaceId, second.id]);
    expect(whole.connection.places).toEqual([{ kind: 'workspace', path: [] }]);
  });

  it('[core:connections-crud] a place from another workspace or nonexistent is not_found of its kind, and nothing is written (neither connection nor agent)', async () => {
    const folderOfOther = await createFolder(testDb.db, { workspaceId: other.workspaceId, spaceId: other.spaceId });
    const before = (await connectionRows(testDb.db)).length;

    expect(await domainErrorOf(newConnection({ name: 'Ghost', places: [{ kind: 'space', id: other.spaceId }] }))).toEqual({ kind: 'not_found', resource: 'space' });
    expect(await domainErrorOf(newConnection({ name: 'Ghost', places: [{ kind: 'workspace' }, { kind: 'folder', id: folderOfOther.id }] }))).toEqual({
      kind: 'not_found',
      resource: 'folder',
    });
    expect(await domainErrorOf(newConnection({ name: 'Ghost', places: [{ kind: 'list', id: randomUUID() }] }))).toEqual({ kind: 'not_found', resource: 'list' });
    expect((await connectionRows(testDb.db)).length).toBe(before);
    expect(await agentsNamed(fx.workspaceId, 'Ghost')).toEqual([]);
  });

  it('[core:connections-crud] the same key repeats the creation without the text and without a second connection', async () => {
    const key = randomUUID();
    const input: CreateConnectionInput = { name: 'Repeated', scopes: [], places: [{ kind: 'workspace' }], expiresInDays: 30 };
    const first = await core.createConnection(fx.ctx, input, key, NOW);
    const again = await core.createConnection(fx.ctx, input, key, later(SECOND));

    expect(first.replayed).toBe(false);
    expect(again).toEqual({ replayed: true, response: { connection: first.response.connection } });
    expect(JSON.stringify(again)).not.toContain('psp_');
    expect(await agentsNamed(fx.workspaceId, 'Repeated')).toHaveLength(1);
  });

  it('[core:connections-crud] the listing brings only the workspace connections, newest first, and getting one from another workspace is not_found', async () => {
    const older = await newConnection({ name: 'First' }, NOW);
    const newer = await newConnection({ name: 'Second' }, later(SECOND));
    const theirs = await newConnection({ name: 'From outside' }, NOW, other.ctx);

    expect((await core.listConnections(fx.ctx, NOW)).map((connection) => connection.id)).toEqual([newer.connection.id, older.connection.id]);
    expect(await core.getConnection(fx.ctx, older.connection.id, NOW)).toEqual(older.connection);
    expect(await domainErrorOf(core.getConnection(fx.ctx, theirs.connection.id, NOW))).toEqual({ kind: 'not_found', resource: 'connection' });
    expect(await domainErrorOf(core.getConnection(fx.ctx, 'connection-1', NOW))).toEqual({ kind: 'not_found', resource: 'connection' });
  });

  it('[core:connections-crud] editing renames the connection and its agent, replaces the scopes and the places, and never touches the validity', async () => {
    const second = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Second' });
    const { token, connection } = await newConnection({ expiresInDays: 30 });

    const renamed = await core.updateConnection(fx.ctx, connection.id, { name: 'Claude Desktop' }, randomUUID(), later(SECOND));
    expect(renamed.response).toMatchObject({ name: 'Claude Desktop', agent: { id: connection.agent.id, name: 'Claude Desktop' }, scopes: ['tasks:write'] });

    const changed = await core.updateConnection(
      fx.ctx,
      connection.id,
      { scopes: ['structure:write', 'docs:archive'], places: [{ kind: 'space', id: second.id }] },
      randomUUID(),
      later(2 * SECOND),
    );
    expect(changed.response).toMatchObject({
      name: 'Claude Desktop',
      scopes: ['docs:archive', 'structure:write'],
      places: [{ kind: 'space', id: second.id, path: ['Second'] }],
      expiresAt: connection.expiresAt,
    });
    const rows = await testDb.db.select().from(connectionPlaces).where(eq(connectionPlaces.connectionId, connection.id));
    expect(rows).toHaveLength(1);
    expect(await core.authenticateMcpToken(token, later(3 * SECOND))).toMatchObject({ connectionId: connection.id });
  });

  it('[core:connections-crud] editing with nothing to change is validation; another workspace is not_found; an id outside the format is validation; a new place from another workspace is not_found', async () => {
    const { connection } = await newConnection();
    const theirs = await newConnection({}, NOW, other.ctx);

    expect(await domainErrorOf(core.updateConnection(fx.ctx, connection.id, {}, randomUUID(), NOW))).toMatchObject({ kind: 'validation' });
    expect(await domainErrorOf(core.updateConnection(fx.ctx, theirs.connection.id, { name: 'X' }, randomUUID(), NOW))).toEqual({ kind: 'not_found', resource: 'connection' });
    expect(await domainErrorOf(core.updateConnection(fx.ctx, 'connection-1', { name: 'X' }, randomUUID(), NOW))).toMatchObject({
      kind: 'validation',
      issues: [{ path: ['connectionId'] }],
    });
    expect(await domainErrorOf(core.updateConnection(fx.ctx, connection.id, { places: [{ kind: 'list', id: other.listId }] }, randomUUID(), NOW))).toEqual({
      kind: 'not_found',
      resource: 'list',
    });
  });

  it('[core:connections-crud] editing keeps the places the connection already holds after they were archived; a new archived place is not_found of its kind', async () => {
    const space = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'File' });
    const folderSpace = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Folders' });
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: folderSpace.id, name: 'Old' });
    const held = [
      { kind: 'space', id: space.id },
      { kind: 'folder', id: folder.id },
      { kind: 'list', id: fx.listId },
    ] as const;
    const { connection } = await newConnection({ places: [...held] });
    await testDb.pool.query('UPDATE spaces SET archived_at = now() WHERE id = $1', [space.id]);
    await testDb.pool.query('UPDATE folders SET archived_at = now() WHERE id = $1', [folder.id]);
    await testDb.pool.query('UPDATE lists SET archived_at = now() WHERE id = $1', [fx.listId]);

    const kept = await core.updateConnection(fx.ctx, connection.id, { scopes: ['docs:write'], places: [...held] }, randomUUID(), later(SECOND));
    expect(kept.response).toMatchObject({ scopes: ['docs:write'], places: held.map((place) => ({ kind: place.kind, id: place.id })) });

    const listSpace = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Lists' });
    const { list } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: listSpace.id });
    await testDb.pool.query('UPDATE lists SET archived_at = now() WHERE id = $1', [list.id]);
    expect(await domainErrorOf(core.updateConnection(fx.ctx, connection.id, { places: [...held, { kind: 'list', id: list.id }] }, randomUUID(), later(2 * SECOND)))).toEqual({
      kind: 'not_found',
      resource: 'list',
    });
  });

  it('[core:connections-crud] the summary shows the open period of the connection and stops showing it 30 minutes after the last write', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now: NOW });
    await core.createTask(grant.ctx, { listId: fx.listId, title: 'Opens the period' }, randomUUID(), later(SECOND));

    const listed = await core.getConnection(fx.ctx, grant.tokenId, later(2 * SECOND));
    expect(listed.openPeriod).toEqual({ id: grant.sessionId, startedAt: NOW.toISOString(), lastWriteAt: later(SECOND).toISOString() });
    expect((await core.getConnection(fx.ctx, grant.tokenId, later(SECOND + 30 * 60 * SECOND))).openPeriod).toBeNull();
  });
});

describe('[core:token-hash] the token text is never stored', () => {
  it('[core:token-hash] the database stores only the sha256, and no column, listing or revocation has the text or the hash', async () => {
    const { token, connection } = await newConnection();
    const hash = createHash('sha256').update(token).digest('hex');
    const rows = await connectionRows(testDb.db);

    expect(rows.find((row) => row.id === connection.id)?.tokenHash).toBe(hash);
    expect(JSON.stringify(rows)).not.toContain(token.slice(4));
    const listed = await core.listConnections(fx.ctx, NOW);
    const revoked = await revokeToken(core, fx.ctx, connection.id, later(SECOND));
    for (const output of [listed, revoked]) {
      expect(JSON.stringify(output)).not.toContain(token);
      expect(JSON.stringify(output)).not.toContain(hash);
    }
    expect(Object.keys(connection).sort()).toEqual(['agent', 'client', 'createdAt', 'createdBy', 'expiresAt', 'id', 'kind', 'lastUsedAt', 'name', 'openPeriod', 'places', 'revokedAt', 'scopes']);
  });
});

describe('[core:token-revoked] revocation', () => {
  it('[core:token-revoked] a revoked connection stops authenticating, and revoking again keeps the date of the first time', async () => {
    const { token, connection } = await newConnection();
    expect(await core.authenticateMcpToken(token, NOW)).not.toBeNull();

    const revoked = await revokeToken(core, fx.ctx, connection.id, later(10 * SECOND));
    const again = await revokeToken(core, fx.ctx, connection.id, later(20 * SECOND));

    expect(revoked.revokedAt).toBe(later(10 * SECOND).toISOString());
    expect(again.revokedAt).toBe(revoked.revokedAt);
    expect(await core.authenticateMcpToken(token, later(30 * SECOND))).toBeNull();
  });

  it('[core:token-revoked] the agent write with a revoked connection is forbidden, even with an open period', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await core.createTask(grant.ctx, { listId: fx.listId, title: 'Before the revocation' }, 'before');

    await revokeToken(core, fx.ctx, grant.tokenId, new Date());

    expect(await domainErrorOf(core.createTask(grant.ctx, { listId: fx.listId, title: 'After' }, 'after'))).toEqual({ kind: 'forbidden' });
  });

  it('[core:token-revoked] a connection from another workspace or nonexistent is not_found; an id outside the format is validation', async () => {
    const theirs = await newConnection({ name: 'From outside' }, NOW, other.ctx);

    expect(await domainErrorOf(revokeToken(core, fx.ctx, theirs.connection.id, NOW))).toEqual({ kind: 'not_found', resource: 'connection' });
    expect(await core.authenticateMcpToken(theirs.token, NOW)).not.toBeNull();
    expect(await domainErrorOf(revokeToken(core, fx.ctx, randomUUID(), NOW))).toEqual({ kind: 'not_found', resource: 'connection' });
    expect(await domainErrorOf(revokeToken(core, fx.ctx, 'token-1', NOW))).toMatchObject({ kind: 'validation', issues: [{ path: ['connectionId'] }] });
  });
});

describe('[core:token-expired] validity', () => {
  it('[core:token-expired] authenticates up to the validity; at its instant and after, null', async () => {
    const { token, connection } = await newConnection({ expiresInDays: 30 });
    const expiresAt = later(30 * DAY);

    expect(connection.expiresAt).toBe(expiresAt.toISOString());
    expect(await core.authenticateMcpToken(token, new Date(expiresAt.getTime() - SECOND))).not.toBeNull();
    expect(await core.authenticateMcpToken(token, expiresAt)).toBeNull();
    expect(await core.authenticateMcpToken(token, later(31 * DAY))).toBeNull();
  });

  it('[core:token-expired] the agent write of an expired connection is forbidden, with the clock of the write', async () => {
    const { token, connection } = await newConnection({ expiresInDays: 30 });
    const auth = await core.authenticateMcpToken(token, NOW);
    if (auth === null) throw new Error('should authenticate');
    const ctx = { workspaceId: auth.workspaceId, actorId: auth.actorId, tokenId: connection.id };

    expect((await core.createTask(ctx, { listId: fx.listId, title: 'Inside the validity' }, 'inside', later(29 * DAY))).replayed).toBe(false);
    expect(await domainErrorOf(core.createTask(ctx, { listId: fx.listId, title: 'Outside' }, 'outside', later(30 * DAY)))).toEqual({ kind: 'forbidden' });
  });
});

describe('connection token authentication', () => {
  it('an unknown token, one outside the format, or a login token gives null; and the connection token does not open a login session', async () => {
    const { token } = await newConnection();
    const login = await core.login({ email: 'dev@physalis.local', password: TEST_USER_PASSWORD }, NOW);

    expect(await core.authenticateMcpToken(`psp_${'A'.repeat(43)}`, NOW)).toBeNull();
    expect(await core.authenticateMcpToken('psp_short', NOW)).toBeNull();
    expect(await core.authenticateMcpToken('', NOW)).toBeNull();
    expect(login).not.toBeNull();
    expect(await core.authenticateMcpToken(login?.session.token ?? '', NOW)).toBeNull();
    expect(await core.authenticate(token, NOW)).toBeNull();
  });

  it('the last use is recorded at first use and then at most once a minute', async () => {
    const { token, connection } = await newConnection();
    const lastUsed = async () => (await core.getConnection(fx.ctx, connection.id, NOW)).lastUsedAt;

    await core.authenticateMcpToken(token, later(10 * SECOND));
    expect(await lastUsed()).toBe(later(10 * SECOND).toISOString());
    await core.authenticateMcpToken(token, later(69 * SECOND));
    expect(await lastUsed()).toBe(later(10 * SECOND).toISOString());
    await core.authenticateMcpToken(token, later(70 * SECOND));
    expect(await lastUsed()).toBe(later(70 * SECOND).toISOString());
  });

  it('the connection of someone who stopped being a member of the workspace no longer authenticates', async () => {
    const { user, actor } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Person who leaves' });
    const { token } = await newConnection({ name: 'Connection of theirs' }, NOW, { workspaceId: fx.workspaceId, actorId: actor.id });
    expect(await core.authenticateMcpToken(token, NOW)).not.toBeNull();

    await removeWorkspaceMember(testDb.db, fx.workspaceId, user.id);

    expect(await core.authenticateMcpToken(token, NOW)).toBeNull();
  });
});

describe('only the person administers connections', () => {
  it('an agent, even with a connection and an open period, does not create, list, edit or revoke connections: forbidden', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const before = (await connectionRows(testDb.db)).length;

    expect(await domainErrorOf(newConnection({ name: 'Of the agent' }, new Date(), grant.ctx))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.listConnections(grant.ctx, NOW))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.updateConnection(grant.ctx, grant.tokenId, { scopes: ['tasks:write', 'docs:write'] }, randomUUID(), NOW))).toEqual({
      kind: 'forbidden',
    });
    expect(await domainErrorOf(revokeToken(core, grant.ctx, grant.tokenId, new Date()))).toEqual({ kind: 'forbidden' });
    expect((await connectionRows(testDb.db)).length).toBe(before);
    expect((await core.getConnection(fx.ctx, grant.tokenId, NOW)).revokedAt).toBeNull();
  });

  it('a person from another workspace gets forbidden on the workspace given', async () => {
    const ctx = { workspaceId: fx.workspaceId, actorId: other.actorId };

    expect(await domainErrorOf(newConnection({ name: 'Intruder' }, NOW, ctx))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.listConnections(ctx, NOW))).toEqual({ kind: 'forbidden' });
  });
});
