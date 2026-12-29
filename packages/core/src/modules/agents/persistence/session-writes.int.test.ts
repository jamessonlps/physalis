import type { SessionWrite } from '@physalis/contracts';
import { activity } from '@physalis/db';
import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import {
  createCoreFixture,
  createUserActor,
  createWorkspace,
  endSession,
  grantAgentSession,
  openTestDb,
  type AgentGrant,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for the session writes');
  exporter.reset();
});

type AgentCtx = AgentGrant['ctx'];

const key = () => randomUUID();

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused with a domain error');
}

async function buildWorld(agent: AgentCtx) {
  const { id: spaceId } = (await core.createSpace(agent, { name: 'Home' }, key())).response;
  const { id: folderId } = (await core.createFolder(agent, { spaceId, name: 'Construction' }, key())).response;
  const { id: folderListId } = (await core.createList(agent, { spaceId, folderId, name: 'Kitchen' }, key())).response;
  const { id: spaceListId } = (await core.createList(agent, { spaceId, name: 'Shopping' }, key())).response;
  const inFolder = (await core.createTask(agent, { listId: folderListId, title: 'Replace the sink' }, key())).response;
  const inSpace = (await core.createTask(agent, { listId: spaceListId, title: 'Buy paint' }, key())).response;
  return { spaceId, folderId, folderListId, spaceListId, inFolder, inSpace };
}

async function writesOf(sessionId: string, input: { cursor?: string | null; limit?: number } = {}) {
  return core.listSessionWrites(fx.ctx, sessionId, input);
}

const summaryOf = (items: readonly SessionWrite[]) => items.map((item) => [item.operation, item.target.kind, item.target.name]);

describe('[core:session-writes] reading a session\'s writes', () => {
  it('[core:session-writes] creating space, folder, list and task appear newest to oldest, each with the target and the place', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const world = await buildWorld(grant.ctx);

    const { items, nextCursor } = await writesOf(grant.sessionId);

    expect(nextCursor).toBeNull();
    expect(summaryOf(items)).toEqual([
      ['create_task', 'task', 'Buy paint'],
      ['create_task', 'task', 'Replace the sink'],
      ['create_list', 'list', 'Shopping'],
      ['create_list', 'list', 'Kitchen'],
      ['create_folder', 'folder', 'Construction'],
      ['create_space', 'space', 'Home'],
    ]);
    expect(items.map((item) => item.target)).toEqual([
      { kind: 'task', id: world.inSpace.id, ref: world.inSpace.ref, name: 'Buy paint', spaceId: world.spaceId, folderId: null, listId: world.spaceListId },
      { kind: 'task', id: world.inFolder.id, ref: world.inFolder.ref, name: 'Replace the sink', spaceId: world.spaceId, folderId: world.folderId, listId: world.folderListId },
      { kind: 'list', id: world.spaceListId, ref: null, name: 'Shopping', spaceId: world.spaceId, folderId: null, listId: null },
      { kind: 'list', id: world.folderListId, ref: null, name: 'Kitchen', spaceId: world.spaceId, folderId: world.folderId, listId: null },
      { kind: 'folder', id: world.folderId, ref: null, name: 'Construction', spaceId: world.spaceId, folderId: null, listId: null },
      { kind: 'space', id: world.spaceId, ref: null, name: 'Home', spaceId: null, folderId: null, listId: null },
    ]);
    expect(items.every((item) => item.changes.length === 0)).toBe(true);
    const times = items.map((item) => Date.parse(item.createdAt));
    expect([...times].sort((left, right) => right - left)).toEqual(times);
  });

  it('[core:session-writes] the change brings the changes field by field, in update_task order, and the target shows the current title', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const created = (await core.createTask(grant.ctx, { listId: fx.listId, title: 'Draft', priority: 'normal' }, key())).response;
    await core.updateTask(grant.ctx, { taskId: created.id, expectedRevision: 1, changes: { priority: 'urgent', title: 'Final version', dueDate: '2026-12-01' } }, key());
    await core.updateTask(grant.ctx, { taskId: created.id, expectedRevision: 2, changes: { dueDate: null, estimateMinutes: 45 } }, key());

    const { items } = await writesOf(grant.sessionId);

    expect(items.map((item) => item.operation)).toEqual(['update_task', 'update_task', 'create_task']);
    expect(items[0]?.changes).toEqual([
      { field: 'dueDate', from: '2026-12-01', to: null },
      { field: 'estimateMinutes', from: null, to: 45 },
    ]);
    expect(items[1]?.changes).toEqual([
      { field: 'title', from: 'Draft', to: 'Final version' },
      { field: 'priority', from: 'normal', to: 'urgent' },
      { field: 'dueDate', from: null, to: '2026-12-01' },
    ]);
    expect(items[2]?.changes).toEqual([]);
    expect(new Set(items.map((item) => item.target.name))).toEqual(new Set(['Final version']));
    expect(items.every((item) => item.target.ref === created.ref && item.target.listId === fx.listId && item.target.spaceId === fx.spaceId)).toBe(true);
  });

  it('[core:session-writes] the target\'s name is the current one: renaming the space, the folder and the list later changes what the write shows', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const world = await buildWorld(grant.ctx);
    await core.renameSpace(fx.ctx, world.spaceId, { name: 'New home' }, key());
    await core.renameFolder(fx.ctx, world.folderId, { name: 'Renovation' }, key());
    await core.renameList(fx.ctx, world.folderListId, { name: 'Copa' }, key());

    const { items } = await writesOf(grant.sessionId);

    expect(items.map((item) => item.target.name)).toEqual(['Buy paint', 'Replace the sink', 'Shopping', 'Copa', 'Renovation', 'New home']);
  });

  it('[core:session-writes] cursor pages neither repeat nor lose writes, until nextCursor is null', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await buildWorld(grant.ctx);
    const all = (await writesOf(grant.sessionId)).items;

    const first = await writesOf(grant.sessionId, { limit: 4 });
    const second = await writesOf(grant.sessionId, { limit: 4, cursor: first.nextCursor });

    expect(first.items).toHaveLength(4);
    expect(first.nextCursor).not.toBeNull();
    expect(second.items).toHaveLength(2);
    expect(second.nextCursor).toBeNull();
    expect([...first.items, ...second.items]).toEqual(all);
    expect(all).toHaveLength(6);
    const exact = await writesOf(grant.sessionId, { limit: 6 });
    expect(exact.nextCursor).toBeNull();
    expect((await writesOf(grant.sessionId, { limit: 1 })).items).toEqual(all.slice(0, 1));
  });

  it('[core:session-writes] writes recorded at the same instant come out in a stable order by id, with no repeats across pages', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const created = (await core.createTask(grant.ctx, { listId: fx.listId, title: 'Tie' }, key())).response;
    const instant = new Date('2030-01-01T15:00:00.123456Z');
    const ids = ['019a0000-0000-7000-8000-00000000aa01', '019a0000-0000-7000-8000-00000000aa02', '019a0000-0000-7000-8000-00000000aa03'];
    for (const [index, id] of ids.entries()) {
      await testDb.db.insert(activity).values({
        id,
        workspaceId: fx.workspaceId,
        actorId: fx.agentActorId,
        operation: 'update_task',
        itemId: created.id,
        before: { priority: null },
        after: { priority: 'high' },
        revision: 2 + index,
        sessionId: grant.sessionId,
        createdAt: instant,
      });
    }

    const first = await writesOf(grant.sessionId, { limit: 2 });
    const second = await writesOf(grant.sessionId, { limit: 2, cursor: first.nextCursor });

    expect([...first.items, ...second.items].map((item) => item.id)).toEqual([ids[2], ids[1], ids[0], expect.any(String)]);
    expect(second.nextCursor).toBeNull();
  });

  it('[core:session-writes] each session sees only its own writes; the person\'s, the session opening\'s and the undo\'s compensations stay out', async () => {
    const first = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const byFirst = (await core.createTask(first.ctx, { listId: fx.listId, title: 'From the first session' }, key())).response;
    await core.createTask(fx.ctx, { listId: fx.listId, title: 'From the person' }, key());
    await endSession(core, fx.ctx, first.sessionId);
    const second = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await core.createTask(second.ctx, { listId: fx.listId, title: 'From the second session' }, key());

    await core.undoAgentSession(fx.ctx, first.sessionId, key());

    expect(summaryOf((await writesOf(first.sessionId)).items)).toEqual([['create_task', 'task', 'From the first session']]);
    expect(summaryOf((await writesOf(second.sessionId)).items)).toEqual([['create_task', 'task', 'From the second session']]);
    const afterUndo = (await writesOf(first.sessionId)).items[0];
    expect(afterUndo?.target.ref).toBe(byFirst.ref);
  });

  it('[core:session-writes] a session with no writes returns the empty list, and the active session can also be read', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });

    expect(await writesOf(grant.sessionId)).toEqual({ items: [], nextCursor: null, totals: [] });
  });

  it('[core:session-totals] the count is per operation, in name order, without the session\'s opening and ending, without the writes of another session nor the person\'s', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const world = await buildWorld(grant.ctx);
    await core.updateTask(grant.ctx, { taskId: world.inSpace.id, expectedRevision: 1, changes: { priority: 'high' } }, key());
    await core.addAgentComment(grant.ctx, world.inSpace.id, { bodyMd: 'First' }, key());
    await core.addAgentComment(grant.ctx, world.inFolder.id, { bodyMd: 'Second' }, key());
    await core.addAgentComment(grant.ctx, world.inFolder.id, { bodyMd: 'Third' }, key());
    await core.createTask(fx.ctx, { listId: fx.listId, title: 'From the person' }, key());
    await endSession(core, fx.ctx, grant.sessionId);
    const other = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await core.createTask(other.ctx, { listId: fx.listId, title: 'From another session' }, key());
    await endSession(core, fx.ctx, other.sessionId);

    const { totals } = await writesOf(grant.sessionId);

    expect(totals).toEqual([
      { operation: 'add_comment', count: 3 },
      { operation: 'create_folder', count: 1 },
      { operation: 'create_list', count: 2 },
      { operation: 'create_space', count: 1 },
      { operation: 'create_task', count: 2 },
      { operation: 'update_task', count: 1 },
    ]);
    expect((await writesOf(other.sessionId)).totals).toEqual([{ operation: 'create_task', count: 1 }]);
    expect((await writesOf((await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId })).sessionId)).totals).toEqual([]);
  });

  it('[core:session-totals-in-pages] the same totals come on the first page, on the following ones and with any limit, even with the empty page at the end', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await buildWorld(grant.ctx);
    const whole = (await writesOf(grant.sessionId)).totals;
    expect(whole.reduce((sum, total) => sum + total.count, 0)).toBe(6);

    const pages = [await writesOf(grant.sessionId, { limit: 1 })];
    for (let cursor = pages[0]?.nextCursor ?? null; cursor !== null; ) {
      const next = await writesOf(grant.sessionId, { limit: 1, cursor });
      pages.push(next);
      cursor = next.nextCursor;
    }

    expect(pages).toHaveLength(6);
    expect(pages.map((page) => page.totals)).toEqual(Array.from({ length: 6 }, () => whole));
    expect((await writesOf(grant.sessionId, { limit: 100 })).totals).toEqual(whole);
    expect((await writesOf(grant.sessionId, { limit: 4 })).totals).toEqual(whole);
  });

  it('[core:session-writes] the agent does not read the writes, not even its own session\'s: forbidden', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await core.createTask(grant.ctx, { listId: fx.listId, title: 'Any' }, key());

    expect(await domainErrorOf(core.listSessionWrites(grant.ctx, grant.sessionId, {}))).toEqual({ kind: 'forbidden' });
  });

  it('[core:session-writes] a session from another workspace, or one that does not exist, is not_found; a person from outside the workspace is forbidden', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const other = await createCoreFixture(testDb.db, 'Another workspace');

    expect(await domainErrorOf(core.listSessionWrites(other.ctx, grant.sessionId, {}))).toEqual({ kind: 'not_found', resource: 'agent_session' });
    expect(await domainErrorOf(core.listSessionWrites(fx.ctx, randomUUID(), {}))).toEqual({ kind: 'not_found', resource: 'agent_session' });
    const stranger = await createWorkspace(testDb.db, { name: 'No access' });
    const outsider = await createUserActor(testDb.db, { workspaceId: stranger.id });
    expect(await domainErrorOf(core.listSessionWrites({ workspaceId: fx.workspaceId, actorId: outsider.actor.id }, grant.sessionId, {}))).toEqual({ kind: 'forbidden' });
  });

  it('[core:session-writes] an id outside the format, a limit outside 1 to 100 and a cursor from another session or an invalid one are validation', async () => {
    const first = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await core.createTask(first.ctx, { listId: fx.listId, title: 'a' }, key());
    await core.createTask(first.ctx, { listId: fx.listId, title: 'b' }, key());
    await endSession(core, fx.ctx, first.sessionId);
    const second = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const cursor = (await writesOf(first.sessionId, { limit: 1 })).nextCursor;

    expect(await domainErrorOf(core.listSessionWrites(fx.ctx, 'session', {}))).toEqual({ kind: 'validation', issues: [{ path: ['sessionId'], code: 'invalid_format' }] });
    expect(await domainErrorOf(writesOf(first.sessionId, { limit: 101 }))).toEqual({ kind: 'validation', issues: [{ path: ['limit'], code: 'too_big' }] });
    expect(await domainErrorOf(writesOf(second.sessionId, { cursor }))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
    expect(await domainErrorOf(writesOf(first.sessionId, { cursor: 'garbage' }))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'invalid_cursor' }] });
  });

  it('[core:session-writes] an activity recorded outside the format becomes PersistenceError, without the content in the message', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await testDb.db.insert(activity).values({
      workspaceId: fx.workspaceId,
      actorId: fx.agentActorId,
      operation: 'create_space',
      itemId: null,
      before: null,
      after: { name: 'no id, secret-xyz' },
      sessionId: grant.sessionId,
    });

    const failure = await writesOf(grant.sessionId).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(PersistenceError);
    expect(failure instanceof Error ? failure.message : '').not.toContain('secret-xyz');
  });

  it('[core:session-writes] the span is the session reading\'s, with workspace, session and feature, without name, title or cursor', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await buildWorld(grant.ctx);
    exporter.reset();

    const page = await writesOf(grant.sessionId, { limit: 2 });
    await writesOf(grant.sessionId, { limit: 2, cursor: page.nextCursor });

    const spans = exporter.getFinishedSpans().filter((span) => span.name === 'agent_session.read');
    expect(spans).toHaveLength(2);
    for (const span of spans) {
      expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: grant.sessionId, feature: 'agents' });
      expect(Object.keys(span.attributes).every((name) => ALLOWED_ATTRIBUTES.has(name))).toBe(true);
      expect(span.status.code).not.toBe(SpanStatusCode.ERROR);
      const exported = JSON.stringify({ attributes: span.attributes, events: span.events, links: span.links });
      for (const secret of ['Home', 'Construction', 'Kitchen', 'Shopping', 'Replace the sink', 'Buy paint', page.nextCursor ?? '']) expect(exported).not.toContain(secret);
    }
  });
});
