import { CONNECTION_SCOPES } from '@physalis/contracts';
import { actors, spaces, users } from '@physalis/db';
import {
  createAgentActor,
  createCoreFixture,
  createFolder,
  createList,
  endSession,
  grantAgentSession,
  issueConnection,
  removeWorkspaceMember,
  revokeToken,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;
let userId: string;
let userEmail: string;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for the session reading');
  const [actor] = await testDb.db.select({ userId: actors.userId }).from(actors).where(eq(actors.id, fx.actorId));
  userId = actor?.userId ?? '';
  const [user] = await testDb.db.select().from(users).where(eq(users.id, userId));
  userEmail = user?.email ?? '';
});

const key = () => `session-${randomUUID()}`;
const minutesAfter = (at: Date, minutes: number) => new Date(at.getTime() + minutes * 60_000);

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused');
}

describe('[core:mcp-session-read] the connection and the open period', () => {
  it('[core:mcp-session-read] gives the agent, the connection with its permissions and places, the person with their time zone, the clock, today and the open period', async () => {
    const now = new Date();
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now });

    const view = await core.readAgentSessionView(grant.ctx, now);

    expect(view).toMatchObject({
      workspaceId: fx.workspaceId,
      agent: { actorId: fx.agentActorId, name: 'Test agent' },
      connection: { id: grant.tokenId, places: [{ kind: 'workspace', path: [] }], expiresAt: null },
      person: { actorId: fx.actorId, name: 'Test person', timezone: 'America/Sao_Paulo' },
      now: now.toISOString(),
      period: { id: grant.sessionId, startedAt: now.toISOString(), lastWriteAt: now.toISOString() },
    });
    expect(view.connection.scopes).toEqual([...CONNECTION_SCOPES]);
    expect(view.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(JSON.stringify(view)).not.toContain(userEmail);
    expect(JSON.stringify(view)).not.toContain('@');
  });

  it('[core:mcp-session-read] the permissions are those of the connection, in order; a read-only connection has none', async () => {
    const now = new Date();
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, scopes: ['docs:write', 'tasks:write'], now });
    expect((await core.readAgentSessionView(grant.ctx, now)).connection.scopes).toEqual(['tasks:write', 'docs:write']);

    const other = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Reader' });
    const reader = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: other.id, scopes: [], now });
    expect((await core.readAgentSessionView(reader.ctx, now)).connection.scopes).toEqual([]);
  });

  it('[core:mcp-session-read] a write moves the last write of the period; a closed period is null and the next write opens another', async () => {
    const now = new Date();
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now });

    await core.createTask(grant.ctx, { listId: fx.listId, title: 'First' }, key(), minutesAfter(now, 5));
    expect((await core.readAgentSessionView(grant.ctx, minutesAfter(now, 6))).period).toEqual({
      id: grant.sessionId,
      startedAt: now.toISOString(),
      lastWriteAt: minutesAfter(now, 5).toISOString(),
    });

    expect((await core.readAgentSessionView(grant.ctx, minutesAfter(now, 35))).period).toBeNull();
    await endSession(core, fx.ctx, grant.sessionId, minutesAfter(now, 35));
    await core.createTask(grant.ctx, { listId: fx.listId, title: 'Second' }, key(), minutesAfter(now, 40));
    const next = (await core.readAgentSessionView(grant.ctx, minutesAfter(now, 41))).period;
    expect(next?.id).not.toBe(grant.sessionId);
    expect(next?.startedAt).toBe(minutesAfter(now, 40).toISOString());
  });

  it('[core:mcp-session-read] a connection that never wrote reads with period null', async () => {
    const { token, connection } = await issueConnection(core, fx.ctx, { name: 'Read only', scopes: [], places: [{ kind: 'workspace' }] });
    expect(token).toMatch(/^psp_/);

    const view = await core.readAgentSessionView({ workspaceId: fx.workspaceId, actorId: connection.agent.id, tokenId: connection.id }, new Date());

    expect(view.period).toBeNull();
    expect(view.connection).toMatchObject({ name: 'Read only', scopes: [] });
    expect(view.agent).toEqual({ actorId: connection.agent.id, name: 'Read only' });
  });

  it('[core:mcp-session-read] only the period of the agent of the connection is shown, not the one of another connection of the workspace', async () => {
    const now = new Date();
    const mine = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now });
    const other = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Another agent' });
    const theirs = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: other.id, now });

    expect((await core.readAgentSessionView(mine.ctx, now)).period?.id).toBe(mine.sessionId);
    const view = await core.readAgentSessionView(theirs.ctx, now);
    expect(view.agent.name).toBe('Another agent');
    expect(view.period?.id).toBe(theirs.sessionId);
  });
});

describe('[core:mcp-session-read] the person and the time zone', () => {
  it('[core:mcp-session-read] today comes from the time zone of the person who created the connection, not from the clock of the server', async () => {
    const now = new Date();
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now });
    const instant = new Date('2026-11-22T20:00:00.000Z');

    await testDb.db.update(users).set({ timezone: 'Asia/Tokyo' }).where(eq(users.id, userId));
    const tokyo = await core.readAgentSessionView(grant.ctx, instant);
    await testDb.db.update(users).set({ timezone: 'America/Los_Angeles' }).where(eq(users.id, userId));
    const losAngeles = await core.readAgentSessionView(grant.ctx, instant);

    expect(tokyo).toMatchObject({ now: instant.toISOString(), today: '2026-11-23', person: { timezone: 'Asia/Tokyo' } });
    expect(losAngeles).toMatchObject({ now: instant.toISOString(), today: '2026-11-22', person: { timezone: 'America/Los_Angeles' } });
  });
});

describe('[core:mcp-session-read] the places of the connection', () => {
  it('[core:mcp-session-read] the path of names of a space, folder or list place, in the order the connection keeps them', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Projects' });
    const { list } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId: folder.id, name: 'Backlog' });
    const now = new Date();
    const read = async (places: NonNullable<Parameters<typeof grantAgentSession>[1]['places']>) => {
      const agent = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: `Agent ${randomUUID().slice(0, 6)}` });
      const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: agent.id, now, places });
      return core.readAgentSessionView(grant.ctx, now);
    };

    expect((await read([{ kind: 'space', id: fx.spaceId }])).connection.places).toEqual([{ kind: 'space', id: fx.spaceId, path: ['Test space'] }]);
    expect((await read([{ kind: 'list', id: list.id }])).connection.places).toEqual([{ kind: 'list', id: list.id, path: ['Test space', 'Projects', 'Backlog'] }]);
    const second = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Standalone' });
    expect((await read([{ kind: 'list', id: second.list.id }, { kind: 'folder', id: folder.id }])).connection.places).toEqual([
      { kind: 'list', id: second.list.id, path: ['Test space', 'Standalone'] },
      { kind: 'folder', id: folder.id, path: ['Test space', 'Projects'] },
    ]);
  });

  it('[core:mcp-session-read] a place in a "Local only" space keeps its shape, but the names never go in the path', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Intimate Journal' });
    const { list } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId: folder.id, name: 'Secret Records' });
    await testDb.db.update(spaces).set({ name: 'Secret Space', aiPolicy: 'local_only' }).where(eq(spaces.id, fx.spaceId));
    const now = new Date();

    for (const place of [{ kind: 'space', id: fx.spaceId }, { kind: 'folder', id: folder.id }, { kind: 'list', id: list.id }] as const) {
      const agent = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: `Agent ${place.kind}` });
      const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: agent.id, now, root: place });

      const view = await core.readAgentSessionView(grant.ctx, now);

      expect(view.connection.places).toEqual([{ ...place, path: [] }]);
      expect(JSON.stringify(view)).not.toMatch(/Secret Space|Intimate Journal|Secret Records/);
    }
  });
});

describe('[core:mcp-session-read] who may read', () => {
  it('[core:mcp-session-read] a revoked connection, an expired one, one of another agent, a context with no connection and the person are forbidden', async () => {
    const now = new Date();
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now });
    const short = await issueConnection(core, fx.ctx, { name: 'Short', scopes: [], places: [{ kind: 'workspace' }], expiresInDays: 30 }, now);
    const shortCtx = { workspaceId: fx.workspaceId, actorId: short.connection.agent.id, tokenId: short.connection.id };
    const other = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Agent foreign' });
    const forbidden = { kind: 'forbidden' };
    const day = 24 * 60;

    expect((await core.readAgentSessionView(shortCtx, minutesAfter(now, 29 * day))).connection.id).toBe(short.connection.id);
    expect(await failureOf(core.readAgentSessionView(shortCtx, minutesAfter(now, 30 * day)))).toEqual(forbidden);
    expect(await failureOf(core.readAgentSessionView({ workspaceId: fx.workspaceId, actorId: other.id, tokenId: grant.tokenId }, now))).toEqual(forbidden);
    expect(await failureOf(core.readAgentSessionView({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, now))).toEqual(forbidden);
    expect(await failureOf(core.readAgentSessionView(fx.ctx, now))).toEqual(forbidden);
    expect(await failureOf(core.readAgentSessionView({ workspaceId: fx.workspaceId, actorId: fx.agentActorId, tokenId: randomUUID() }, now))).toEqual(forbidden);

    await revokeToken(core, fx.ctx, grant.tokenId, now);
    expect(await failureOf(core.readAgentSessionView(grant.ctx, now))).toEqual(forbidden);
  });

  it('[core:mcp-session-read] a connection whose creator is no longer a member of the workspace is forbidden', async () => {
    const now = new Date();
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now });
    expect((await core.readAgentSessionView(grant.ctx, now)).agent.actorId).toBe(fx.agentActorId);

    await removeWorkspaceMember(testDb.db, fx.workspaceId, userId);

    expect(await failureOf(core.readAgentSessionView(grant.ctx, now))).toEqual({ kind: 'forbidden' });
  });

  it('[core:mcp-session-read] an actor of another workspace is forbidden, and a connection of another workspace does not read', async () => {
    const now = new Date();
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now });
    const stranger = await createCoreFixture(testDb.db, 'Foreign workspace of the session');

    expect(await failureOf(core.readAgentSessionView({ workspaceId: stranger.workspaceId, actorId: fx.agentActorId, tokenId: grant.tokenId }, now))).toEqual({ kind: 'forbidden' });
    expect(await failureOf(core.readAgentSessionView({ workspaceId: stranger.workspaceId, actorId: stranger.agentActorId, tokenId: grant.tokenId }, now))).toEqual({ kind: 'forbidden' });
  });
});
