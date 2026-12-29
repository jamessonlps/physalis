import type { ConnectionScope, CreateConnectionInput } from '@physalis/contracts';
import { agentSessions, spaces } from '@physalis/db';
import {
  activitySessions,
  createCoreFixture,
  createFolder,
  createList,
  createSpace,
  createTaskViaCore,
  createUserActor,
  issueConnection,
  openTestDb,
  removeWorkspaceMember,
  revokeToken,
  structureSnapshot,
  workspaceSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Core } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;
let folderId: string;
let folderListId: string;
let secondSpaceId: string;
let secondListId: string;
let outsideSpaceId: string;
let outsideListId: string;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for the connection writes');
  folderId = (await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId })).id;
  folderListId = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId, name: 'Folder list' })).list.id;
  secondSpaceId = (await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Second space', position: 'a1' })).id;
  secondListId = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: secondSpaceId, name: 'List of the second' })).list.id;
  outsideSpaceId = (await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Space from outside', position: 'a2' })).id;
  outsideListId = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: outsideSpaceId, name: 'Outside list' })).list.id;
});

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused with a domain error');
}

const NOW = new Date('2026-12-18T12:00:00.000Z');
const minutesAfter = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const key = () => `connection-${randomUUID()}`;

async function connect(input: Partial<CreateConnectionInput> = {}, by: { workspaceId: string; actorId: string } = fx.ctx) {
  const { connection } = await issueConnection(core, by, { name: 'Claude Code', scopes: ['tasks:write'], places: [{ kind: 'workspace' }], ...input }, NOW);
  return { connection, ctx: { workspaceId: fx.workspaceId, actorId: connection.agent.id, tokenId: connection.id } };
}

const twoSpaces = (scopes: ConnectionScope[]) => connect({ scopes, places: [{ kind: 'space', id: fx.spaceId }, { kind: 'space', id: secondSpaceId }] });

async function periodsOf(agentActorId: string) {
  return testDb.db.select().from(agentSessions).where(eq(agentSessions.agentActorId, agentActorId));
}

async function snapshot() {
  return { structure: await structureSnapshot(testDb.db, fx.workspaceId), tasks: await workspaceSnapshot(testDb.db, fx.workspaceId) };
}

describe('[core:connection-writes] the scope and the places decide, with no session', () => {
  it('[core:connection-writes] with tasks:write in two spaces, the agent creates a task in each without opening anything, both in the same period', async () => {
    const { connection, ctx } = await twoSpaces(['tasks:write']);

    const first = await core.createTask(ctx, { listId: fx.listId, title: 'In the first space' }, key(), minutesAfter(1));
    const second = await core.createTask(ctx, { listId: secondListId, title: 'In the second space' }, key(), minutesAfter(2));

    expect([first.replayed, second.replayed]).toEqual([false, false]);
    const periods = await periodsOf(connection.agent.id);
    expect(periods).toHaveLength(1);
    const writes = (await activitySessions(testDb.db, fx.workspaceId)).filter((entry) => entry.operation === 'create_task');
    expect(writes).toEqual([
      { operation: 'create_task', sessionId: periods[0]?.id },
      { operation: 'create_task', sessionId: periods[0]?.id },
    ]);
    expect((await activitySessions(testDb.db, fx.workspaceId)).map((entry) => entry.operation)).not.toContain('create_agent_session');
  });

  it('[core:connection-writes] outside every place is not_found, like an item that does not exist, and nothing is written', async () => {
    const { connection, ctx } = await twoSpaces(['tasks:write', 'structure:write']);
    const outsideTask = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: outsideListId });
    const before = await snapshot();

    expect(await domainErrorOf(core.createTask(ctx, { listId: outsideListId, title: 'Outside' }, key(), minutesAfter(1)))).toMatchObject({ kind: 'not_found' });
    expect(await domainErrorOf(core.createList(ctx, { spaceId: outsideSpaceId, name: 'Outside' }, key(), minutesAfter(1)))).toMatchObject({ kind: 'not_found' });
    expect(
      await domainErrorOf(core.updateTask(ctx, { taskId: outsideTask.id, expectedRevision: 1, changes: { priority: 'high' } }, key(), minutesAfter(1))),
    ).toMatchObject({ kind: 'not_found' });

    expect(await snapshot()).toEqual(before);
    expect(await periodsOf(connection.agent.id)).toEqual([]);
  });

  it('[core:connection-writes] a write whose scope the connection lacks is forbidden naming the scope, before looking at the place, and nothing is written', async () => {
    const { connection, ctx } = await twoSpaces(['tasks:write']);
    const before = await snapshot();

    expect(await domainErrorOf(core.createAgentDoc(ctx, { title: 'Doc', location: { kind: 'space', id: fx.spaceId } }, key(), minutesAfter(1)))).toEqual({
      kind: 'forbidden',
      scope: 'docs:write',
    });
    expect(await domainErrorOf(core.createList(ctx, { spaceId: fx.spaceId, name: 'List' }, key(), minutesAfter(1)))).toEqual({ kind: 'forbidden', scope: 'structure:write' });
    expect(await domainErrorOf(core.createList(ctx, { spaceId: outsideSpaceId, name: 'List' }, key(), minutesAfter(1)))).toEqual({ kind: 'forbidden', scope: 'structure:write' });

    expect(await snapshot()).toEqual(before);
    expect(await periodsOf(connection.agent.id)).toEqual([]);
  });

  it('[core:connection-writes] a read-only connection (no scope) writes nothing; every scope opens only its own group', async () => {
    const reader = await connect({ scopes: [] });
    expect(await domainErrorOf(core.createTask(reader.ctx, { listId: fx.listId, title: 'No' }, key(), minutesAfter(1)))).toEqual({ kind: 'forbidden', scope: 'tasks:write' });

    const structure = await connect({ scopes: ['structure:write'] });
    expect((await core.createList(structure.ctx, { spaceId: fx.spaceId, name: 'Through the structure' }, key(), minutesAfter(1))).replayed).toBe(false);
    expect(await domainErrorOf(core.createTask(structure.ctx, { listId: fx.listId, title: 'No' }, key(), minutesAfter(1)))).toEqual({ kind: 'forbidden', scope: 'tasks:write' });
  });

  it('[core:connection-writes] creating a space needs the whole workspace as a place: with places in spaces it is forbidden', async () => {
    const spaced = await twoSpaces(['structure:write']);
    expect(await domainErrorOf(core.createSpace(spaced.ctx, { name: 'Brand new space' }, key(), minutesAfter(1)))).toEqual({ kind: 'forbidden' });

    const whole = await connect({ scopes: ['structure:write'] });
    expect((await core.createSpace(whole.ctx, { name: 'Brand new space' }, key(), minutesAfter(1))).replayed).toBe(false);
  });

  it('[core:connection-writes] a "Local only" space stays forbidden, even when it is one of the places', async () => {
    const { ctx } = await twoSpaces(['tasks:write']);
    await testDb.db.update(spaces).set({ aiPolicy: 'local_only' }).where(eq(spaces.id, secondSpaceId));

    expect(await domainErrorOf(core.createTask(ctx, { listId: secondListId, title: 'Local only' }, key(), minutesAfter(1)))).toEqual({ kind: 'forbidden' });
    expect((await core.createTask(ctx, { listId: fx.listId, title: 'In the other' }, key(), minutesAfter(1))).replayed).toBe(false);
  });

  it('[core:connection-writes] an edit of the connection holds on the next write: a scope taken away is forbidden, a place added is within reach', async () => {
    const { connection, ctx } = await connect({ scopes: ['tasks:write', 'docs:write'], places: [{ kind: 'space', id: fx.spaceId }] });
    expect(await domainErrorOf(core.createTask(ctx, { listId: outsideListId, title: 'Still outside' }, key(), minutesAfter(1)))).toMatchObject({ kind: 'not_found' });

    await core.updateConnection(fx.ctx, connection.id, { scopes: ['tasks:write'], places: [{ kind: 'space', id: fx.spaceId }, { kind: 'list', id: outsideListId }] }, key(), minutesAfter(2));

    expect((await core.createTask(ctx, { listId: outsideListId, title: 'Now inside' }, key(), minutesAfter(3))).replayed).toBe(false);
    expect(await domainErrorOf(core.createAgentDoc(ctx, { title: 'Doc', location: { kind: 'space', id: fx.spaceId } }, key(), minutesAfter(3)))).toEqual({
      kind: 'forbidden',
      scope: 'docs:write',
    });
  });

  it('[core:connection-writes] a folder or a list place reaches what is inside it and nothing next to it', async () => {
    const { ctx } = await connect({ scopes: ['tasks:write', 'structure:write'], places: [{ kind: 'folder', id: folderId }] });

    expect((await core.createTask(ctx, { listId: folderListId, title: 'In the folder' }, key(), minutesAfter(1))).replayed).toBe(false);
    expect((await core.createList(ctx, { spaceId: fx.spaceId, folderId, name: 'In the folder' }, key(), minutesAfter(1))).replayed).toBe(false);
    expect(await domainErrorOf(core.createTask(ctx, { listId: fx.listId, title: 'Beside' }, key(), minutesAfter(1)))).toMatchObject({ kind: 'not_found' });
    expect(await domainErrorOf(core.createList(ctx, { spaceId: fx.spaceId, name: 'In the space' }, key(), minutesAfter(1)))).toMatchObject({ kind: 'not_found' });
  });
});

describe('[core:connection-writes] who may write', () => {
  it('[core:connection-writes] no connection in the context, a connection of another agent, a revoked one and one whose creator left are forbidden', async () => {
    const { connection, ctx } = await connect();
    const other = await connect({ name: 'Other' });
    const write = (context: { workspaceId: string; actorId: string; tokenId?: string }) =>
      domainErrorOf(core.createTask(context, { listId: fx.listId, title: 'Rejected' }, key(), minutesAfter(1)));

    expect(await write({ workspaceId: fx.workspaceId, actorId: connection.agent.id })).toEqual({ kind: 'forbidden' });
    expect(await write({ ...ctx, tokenId: other.connection.id })).toEqual({ kind: 'forbidden' });
    await revokeToken(core, fx.ctx, connection.id, NOW);
    expect(await write(ctx)).toEqual({ kind: 'forbidden' });

    const { user, actor } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Who leaves' });
    const theirs = await connect({ name: 'Theirs' }, { workspaceId: fx.workspaceId, actorId: actor.id });
    await removeWorkspaceMember(testDb.db, fx.workspaceId, user.id);
    expect(await write(theirs.ctx)).toEqual({ kind: 'forbidden' });
  });

  it('[core:connection-writes] the person writes with no period, and the activity carries none', async () => {
    await core.createTask(fx.ctx, { listId: outsideListId, title: 'From the person' }, key(), minutesAfter(1));

    expect((await activitySessions(testDb.db, fx.workspaceId)).filter((entry) => entry.operation === 'create_task')).toEqual([{ operation: 'create_task', sessionId: null }]);
  });

  it('[core:connection-writes] repeating a completed write returns the stored response, even after the scope was taken away and the period closed', async () => {
    const { connection, ctx } = await connect();
    const writeKey = key();
    const first = await core.createTask(ctx, { listId: fx.listId, title: 'Once' }, writeKey, minutesAfter(1));

    await core.updateConnection(fx.ctx, connection.id, { scopes: [] }, key(), minutesAfter(2));
    const again = await core.createTask(ctx, { listId: fx.listId, title: 'Once' }, writeKey, minutesAfter(90));

    expect(again).toEqual({ ...first, replayed: true });
    expect(await periodsOf(connection.agent.id)).toHaveLength(1);
  });
});
