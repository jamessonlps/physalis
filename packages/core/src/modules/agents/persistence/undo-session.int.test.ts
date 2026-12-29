import type { CreateTaskInput, TaskChanges, TaskOutput } from '@physalis/contracts';
import {
  createCoreFixture,
  endSession,
  grantAgentSession,
  idempotencyEntries,
  lastSessionActivityId,
  openTestDb,
  sessionUsage,
  structureSnapshot,
  taskState,
  undoActivity,
  workspaceSnapshot,
  type AgentGrant,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Core } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;

const TRACE = '0af7651916cd43dd8448eb211c80319c';

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Undo workspace');
});

type AgentCtx = AgentGrant['ctx'];

async function agentSession(run: (agent: AgentCtx) => Promise<void>): Promise<string> {
  const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
  await run(grant.ctx);
  await endSession(core, fx.ctx, grant.sessionId);
  return grant.sessionId;
}

async function create(ctx: AgentCtx | CoreFixture['ctx'], input: Partial<CreateTaskInput> & { title: string }): Promise<TaskOutput> {
  const { response } = await core.createTask(ctx, { listId: fx.listId, ...input }, randomUUID());
  return core.getTask(fx.ctx, response.id);
}

async function update(ctx: AgentCtx | CoreFixture['ctx'], taskId: string, changes: TaskChanges): Promise<number> {
  const current = await core.getTask(fx.ctx, taskId);
  return (await core.updateTask(ctx, { taskId, expectedRevision: current.revision, changes }, randomUUID())).response.revision;
}

async function undo(sessionId: string, key: string = randomUUID()) {
  return core.undoAgentSession({ ...fx.ctx, traceId: TRACE }, sessionId, key);
}

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

describe('[core:undo-archives-created] tasks created by the session', () => {
  it('[core:undo-archives-created] they are archived with revision + 1 and an undo_session activity of the person that points at the session\'s last activity', async () => {
    let first: TaskOutput | undefined;
    let second: TaskOutput | undefined;
    const sessionId = await agentSession(async (agent) => {
      first = await create(agent, { title: 'Imported A' });
      second = await create(agent, { title: 'Imported B' });
      await update(agent, second.id, { priority: 'high' });
    });
    if (first === undefined || second === undefined) throw new Error('tasks missing');
    const usage = await sessionUsage(testDb.db, sessionId);

    const { response, replayed } = await undo(sessionId, 'undo-archives');

    expect(replayed).toBe(false);
    expect(response).toEqual({
      sessionId,
      items: [
        { itemId: first.id, ref: first.ref, title: 'Imported A', effect: 'archive', reason: 'created_by_session', detail: null },
        { itemId: second.id, ref: second.ref, title: 'Imported B', effect: 'archive', reason: 'created_by_session', detail: null },
      ],
      alreadyUndone: 0,
      comments: [],
      docs: [],
      containers: [],
      renames: [],
      moves: [],
    });
    const firstState = await taskState(testDb.db, fx.workspaceId, first.id);
    const secondState = await taskState(testDb.db, fx.workspaceId, second.id);
    expect(firstState).toMatchObject({ title: 'Imported A', revision: 2 });
    expect(secondState).toMatchObject({ title: 'Imported B', priority: 'high', revision: 3 });
    if (firstState.archivedAt === null || secondState.archivedAt === null) throw new Error('did not archive');
    expect(await undoActivity(testDb.db, fx.workspaceId)).toEqual([
      {
        itemId: first.id,
        actorId: fx.actorId,
        sessionId: null,
        compensatedActivityId: await lastSessionActivityId(testDb.db, fx.workspaceId, sessionId, first.id),
        before: { archivedAt: null },
        after: { archivedAt: firstState.archivedAt.toISOString() },
        revision: 2,
        traceId: TRACE,
      },
      {
        itemId: second.id,
        actorId: fx.actorId,
        sessionId: null,
        compensatedActivityId: await lastSessionActivityId(testDb.db, fx.workspaceId, sessionId, second.id),
        before: { archivedAt: null },
        after: { archivedAt: secondState.archivedAt.toISOString() },
        revision: 3,
        traceId: TRACE,
      },
    ]);
    expect((await core.getTask(fx.ctx, first.id)).archivedAt).toBe(firstState.archivedAt.toISOString());
    expect(await sessionUsage(testDb.db, sessionId)).toEqual(usage);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.operation === 'undo_session')).toEqual([
      { actorId: fx.actorId, operation: 'undo_session', key: 'undo-archives', response },
    ]);
  });
});

describe('[core:undo-restores-changed] tasks that already existed and were changed by the session', () => {
  it('[core:undo-restores-changed] fields, revision, tsv and the activity with compensated_activity_id go back to the state from before the session', async () => {
    const original = await create(fx.ctx, {
      title: 'Original plan',
      descriptionMd: 'Original text',
      priority: 'normal',
      dueDate: '2026-11-20',
    });
    const priorityOnly = await create(fx.ctx, { title: 'Only the priority' });
    const before = await taskState(testDb.db, fx.workspaceId, original.id);
    const sessionId = await agentSession(async (agent) => {
      await update(agent, original.id, {
        title: 'Agent plan',
        descriptionMd: "Agent's text",
        statusId: fx.statusIds.active,
        dueDate: null,
        estimateMinutes: 45,
      });
      await update(agent, priorityOnly.id, { priority: 'urgent' });
    });
    const changed = await taskState(testDb.db, fx.workspaceId, original.id);

    const { response } = await undo(sessionId);

    expect(response.items).toEqual([
      { itemId: original.id, ref: original.ref, title: 'Original plan', effect: 'restore', reason: 'changed_by_session', detail: null },
      { itemId: priorityOnly.id, ref: priorityOnly.ref, title: 'Only the priority', effect: 'restore', reason: 'changed_by_session', detail: null },
    ]);
    const restored = await taskState(testDb.db, fx.workspaceId, original.id);
    expect(restored).toEqual({ ...before, revision: 3, updatedAt: restored.updatedAt });
    expect(restored.tsv).toBe(before.tsv);
    expect(restored.tsv).not.toBe(changed.tsv);
    expect(restored.archivedAt).toBeNull();
    expect(await taskState(testDb.db, fx.workspaceId, priorityOnly.id)).toMatchObject({ priority: null, revision: 3 });
    expect(await undoActivity(testDb.db, fx.workspaceId)).toEqual([
      {
        itemId: original.id,
        actorId: fx.actorId,
        sessionId: null,
        compensatedActivityId: await lastSessionActivityId(testDb.db, fx.workspaceId, sessionId, original.id),
        before: {
          title: 'Agent plan',
          descriptionMd: "Agent's text",
          statusId: fx.statusIds.active,
          dueDate: null,
          estimateMinutes: 45,
        },
        after: {
          title: 'Original plan',
          descriptionMd: 'Original text',
          statusId: fx.statusIds.notStarted,
          dueDate: '2026-11-20',
          estimateMinutes: null,
        },
        revision: 3,
        traceId: TRACE,
      },
      {
        itemId: priorityOnly.id,
        actorId: fx.actorId,
        sessionId: null,
        compensatedActivityId: await lastSessionActivityId(testDb.db, fx.workspaceId, sessionId, priorityOnly.id),
        before: { priority: 'urgent' },
        after: { priority: null },
        revision: 3,
        traceId: TRACE,
      },
    ]);
    const history = await core.listTaskActivity(fx.ctx, priorityOnly.id, {});
    expect(history.items.map((entry) => [entry.operation, entry.actor.id, entry.revision, entry.changes])).toEqual([
      ['create_task', fx.actorId, 1, []],
      ['update_task', fx.agentActorId, 2, [{ field: 'priority', from: null, to: 'urgent' }]],
      ['undo_session', fx.actorId, 3, [{ field: 'priority', from: 'urgent', to: null }]],
    ]);
  });
});

describe('[core:undo-one-compensation-per-item] one compensation per task', () => {
  it('[core:undo-one-compensation-per-item] several changes by the session on the same task become a single compensation, and a second undo does not compensate again', async () => {
    const existing = await create(fx.ctx, { title: 'Original', priority: 'normal' });
    let imported: TaskOutput | undefined;
    const sessionId = await agentSession(async (agent) => {
      imported = await create(agent, { title: 'Imported' });
      await update(agent, imported.id, { title: 'Imported 2' });
      await update(agent, imported.id, { priority: 'high' });
      await update(agent, existing.id, { title: 'First from the agent' });
      await update(agent, existing.id, { title: 'Second from the agent', priority: 'urgent' });
      await update(agent, existing.id, { priority: 'high', estimateMinutes: 10 });
    });
    if (imported === undefined) throw new Error('task missing');

    const first = await undo(sessionId);

    expect(first.response.items.map((item) => [item.itemId, item.effect])).toEqual([
      [imported.id, 'archive'],
      [existing.id, 'restore'],
    ]);
    expect(await taskState(testDb.db, fx.workspaceId, existing.id)).toMatchObject({
      title: 'Original',
      priority: 'normal',
      estimateMinutes: null,
      revision: 5,
    });
    expect(await taskState(testDb.db, fx.workspaceId, imported.id)).toMatchObject({ title: 'Imported 2', revision: 4 });
    const compensations = await undoActivity(testDb.db, fx.workspaceId);
    expect(compensations.map((entry) => [entry.itemId, entry.compensatedActivityId])).toEqual([
      [imported.id, await lastSessionActivityId(testDb.db, fx.workspaceId, sessionId, imported.id)],
      [existing.id, await lastSessionActivityId(testDb.db, fx.workspaceId, sessionId, existing.id)],
    ]);
    const snapshot = await workspaceSnapshot(testDb.db, fx.workspaceId);

    const second = await undo(sessionId);

    expect(second.replayed).toBe(false);
    expect(second.response).toEqual({ ...first.response, items: [], alreadyUndone: 2 });
    expect(await undoActivity(testDb.db, fx.workspaceId)).toEqual(compensations);
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual({ ...snapshot, idempotencyKeys: snapshot.idempotencyKeys + 1 });
    expect(await core.previewUndoAgentSession(fx.ctx, sessionId)).toEqual(second.response);
  });
});

describe('[core:undo-preserves-your-edit] your edit after the session', () => {
  it('[core:undo-preserves-your-edit] a task created or changed by the session and edited by you afterwards stays as it is, with no change to the revision or the activity', async () => {
    const existing = await create(fx.ctx, { title: 'Original' });
    let imported: TaskOutput | undefined;
    const sessionId = await agentSession(async (agent) => {
      imported = await create(agent, { title: 'Imported' });
      await update(agent, existing.id, { title: 'Of the agent' });
    });
    if (imported === undefined) throw new Error('task missing');
    await update(fx.ctx, existing.id, { title: 'My edit' });
    await update(fx.ctx, imported.id, { priority: 'urgent' });
    const states = async () => [await taskState(testDb.db, fx.workspaceId, existing.id), await taskState(testDb.db, fx.workspaceId, imported?.id ?? '')];
    const before = await states();
    const activityCount = (await workspaceSnapshot(testDb.db, fx.workspaceId)).activity;

    expect((await core.previewUndoAgentSession(fx.ctx, sessionId)).items.map((item) => [item.title, item.effect, item.reason])).toEqual([
      ['Imported', 'preserve', 'changed_after_session'],
      ['My edit', 'preserve', 'changed_after_session'],
    ]);
    const { response } = await undo(sessionId);

    expect(response.items.map((item) => [item.itemId, item.title, item.effect, item.reason])).toEqual([
      [imported.id, 'Imported', 'preserve', 'changed_after_session'],
      [existing.id, 'My edit', 'preserve', 'changed_after_session'],
    ]);
    expect(await states()).toEqual(before);
    expect(await undoActivity(testDb.db, fx.workspaceId)).toEqual([]);
    expect((await workspaceSnapshot(testDb.db, fx.workspaceId)).activity).toBe(activityCount);
    expect((await undo(sessionId)).response).toEqual(response);
  });
});

describe('[core:undo-conflict-later-child] subtask created later outside the session', () => {
  it('[core:undo-conflict-later-child] the parent created by the session becomes a conflict and stays, with the subtask; the other tasks of the session are undone', async () => {
    let mother: TaskOutput | undefined;
    let other: TaskOutput | undefined;
    const sessionId = await agentSession(async (agent) => {
      mother = await create(agent, { title: 'Imported parent' });
      other = await create(agent, { title: 'Other imported' });
    });
    if (mother === undefined || other === undefined) throw new Error('tasks missing');
    const daughter = await create(fx.ctx, { title: 'Mine subtask', parentTaskId: mother.id });
    const before = await taskState(testDb.db, fx.workspaceId, mother.id);

    const { response } = await undo(sessionId);

    expect(response.items.map((item) => [item.itemId, item.effect, item.reason])).toEqual([
      [mother.id, 'conflict', 'child_created_after'],
      [other.id, 'archive', 'created_by_session'],
    ]);
    expect(await taskState(testDb.db, fx.workspaceId, mother.id)).toEqual(before);
    expect((await taskState(testDb.db, fx.workspaceId, daughter.id)).archivedAt).toBeNull();
    expect((await undoActivity(testDb.db, fx.workspaceId)).map((entry) => entry.itemId)).toEqual([other.id]);
    expect((await core.listSubtasks(fx.ctx, mother.id)).items.map((item) => item.id)).toEqual([daughter.id]);
  });
});

describe('[core:undo-session-subtasks] subtasks created by the same session', () => {
  it('[core:undo-session-subtasks] are archived along with the parent (one-level subtasks), each with its own compensation', async () => {
    const created: TaskOutput[] = [];
    const sessionId = await agentSession(async (agent) => {
      const mother = await create(agent, { title: 'Parent' });
      const daughter = await create(agent, { title: 'Child', parentTaskId: mother.id });
      const sister = await create(agent, { title: 'Sibling', parentTaskId: mother.id });
      created.push(mother, daughter, sister);
    });

    const { response } = await undo(sessionId);

    expect(response.items.map((item) => [item.title, item.effect, item.reason])).toEqual([
      ['Parent', 'archive', 'created_by_session'],
      ['Child', 'archive', 'created_by_session'],
      ['Sibling', 'archive', 'created_by_session'],
    ]);
    for (const task of created) expect((await taskState(testDb.db, fx.workspaceId, task.id)).archivedAt).not.toBeNull();
    expect((await undoActivity(testDb.db, fx.workspaceId)).map((entry) => entry.itemId)).toEqual(created.map((task) => task.id));
    expect((await core.listTasks(fx.ctx, { listId: fx.listId })).total).toBe(0);
  });

  it('[core:undo-session-subtasks] a session subtask edited by you afterwards stays, and the parent becomes a child_kept conflict', async () => {
    let mother: TaskOutput | undefined;
    let daughter: TaskOutput | undefined;
    const sessionId = await agentSession(async (agent) => {
      mother = await create(agent, { title: 'Parent' });
      daughter = await create(agent, { title: 'Child', parentTaskId: mother.id });
    });
    if (mother === undefined || daughter === undefined) throw new Error('tasks missing');
    await update(fx.ctx, daughter.id, { title: 'Edited child' });

    const { response } = await undo(sessionId);

    expect(response.items.map((item) => [item.title, item.effect, item.reason])).toEqual([
      ['Parent', 'conflict', 'child_kept'],
      ['Edited child', 'preserve', 'changed_after_session'],
    ]);
    expect((await taskState(testDb.db, fx.workspaceId, mother.id)).archivedAt).toBeNull();
    expect(await undoActivity(testDb.db, fx.workspaceId)).toEqual([]);
  });
});

describe('[core:undo-preview-no-effect] preview', () => {
  it('[core:undo-preview-no-effect] shows the effect on each task without writing anything, not even a key, and also applies to the active session', async () => {
    const existing = await create(fx.ctx, { title: 'Original' });
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const imported = await create(grant.ctx, { title: 'Imported' });
    await update(grant.ctx, existing.id, { title: 'Of the agent' });
    const snapshot = async () => ({
      counts: await workspaceSnapshot(testDb.db, fx.workspaceId),
      keys: await idempotencyEntries(testDb.db, fx.workspaceId),
      tasks: [await taskState(testDb.db, fx.workspaceId, existing.id), await taskState(testDb.db, fx.workspaceId, imported.id)],
    });
    const before = await snapshot();
    const expected = {
      sessionId: grant.sessionId,
      items: [
        { itemId: imported.id, ref: imported.ref, title: 'Imported', effect: 'archive', reason: 'created_by_session', detail: null },
        { itemId: existing.id, ref: existing.ref, title: 'Of the agent', effect: 'restore', reason: 'changed_by_session', detail: null },
      ],
      alreadyUndone: 0,
      comments: [],
      docs: [],
      containers: [],
      renames: [],
      moves: [],
    };

    expect(await core.previewUndoAgentSession(fx.ctx, grant.sessionId)).toEqual(expected);
    expect(await snapshot()).toEqual(before);

    await endSession(core, fx.ctx, grant.sessionId);
    const ended = await snapshot();
    expect(await core.previewUndoAgentSession(fx.ctx, grant.sessionId)).toEqual(expected);
    expect(await core.previewUndoAgentSession(fx.ctx, grant.sessionId)).toEqual(expected);
    expect(await snapshot()).toEqual(ended);
    expect(ended.tasks).toEqual(before.tasks);
    expect((await undo(grant.sessionId)).response.items.map((item) => [item.title, item.effect])).toEqual([
      ['Imported', 'archive'],
      ['Original', 'restore'],
    ]);
  });
});


describe('[core:undo-cross-workspace] session from another workspace', () => {
  it('[core:undo-cross-workspace] the preview and the application give not_found, like a nonexistent session, writing nothing in any workspace', async () => {
    let imported: TaskOutput | undefined;
    const sessionId = await agentSession(async (agent) => {
      imported = await create(agent, { title: 'Imported' });
    });
    if (imported === undefined) throw new Error('task missing');
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const beforeA = await workspaceSnapshot(testDb.db, fx.workspaceId);
    const beforeB = await workspaceSnapshot(testDb.db, other.workspaceId);
    const notFound = { kind: 'not_found', resource: 'agent_session' };

    expect(await domainErrorOf(core.previewUndoAgentSession(other.ctx, sessionId))).toEqual(notFound);
    expect(await domainErrorOf(core.undoAgentSession(other.ctx, sessionId, 'from-outside'))).toEqual(notFound);
    expect(await domainErrorOf(core.undoAgentSession(fx.ctx, randomUUID(), 'nonexistent'))).toEqual(notFound);
    expect(await domainErrorOf(core.previewUndoAgentSession(fx.ctx, randomUUID()))).toEqual(notFound);
    expect(await domainErrorOf(core.undoAgentSession(fx.ctx, 'not-a-uuid', 'invalid'))).toEqual({
      kind: 'validation',
      issues: [{ path: ['sessionId'], code: 'invalid_format' }],
    });

    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(beforeA);
    expect(await workspaceSnapshot(testDb.db, other.workspaceId)).toEqual(beforeB);
    expect((await taskState(testDb.db, fx.workspaceId, imported.id)).archivedAt).toBeNull();
  });
});

describe('[core:undo-agent-refused] agent asking for the undo', () => {
  it('[core:undo-agent-refused] the preview and the application are forbidden, without reserving a key or writing anything', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const imported = await create(grant.ctx, { title: 'Imported' });
    await endSession(core, fx.ctx, grant.sessionId);
    const before = await workspaceSnapshot(testDb.db, fx.workspaceId);

    expect(await domainErrorOf(core.previewUndoAgentSession(grant.ctx, grant.sessionId))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.undoAgentSession(grant.ctx, grant.sessionId, 'by-agent'))).toEqual({ kind: 'forbidden' });

    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.operation === 'undo_session')).toEqual([]);
    expect((await taskState(testDb.db, fx.workspaceId, imported.id)).archivedAt).toBeNull();
  });
});

describe('[core:undo-structure-kept] the session\'s spaces, folders and lists', () => {
  it('[core:undo-structure-kept] the container with outside content stays, with its parents; the empty one is archived', async () => {
    let listId = '';
    let otherListId = '';
    let folderId = '';
    let spaceId = '';
    let imported: TaskOutput | undefined;
    const sessionId = await agentSession(async (agent) => {
      const space = (await core.createSpace(agent, { name: 'Imported space' }, randomUUID())).response;
      const folder = (await core.createFolder(agent, { spaceId: space.id, name: 'Imported folder' }, randomUUID())).response;
      const list = (await core.createList(agent, { spaceId: space.id, folderId: folder.id, name: 'Imported list' }, randomUUID())).response;
      const other = (await core.createList(agent, { spaceId: space.id, name: 'Another list' }, randomUUID())).response;
      spaceId = space.id;
      folderId = folder.id;
      listId = list.id;
      otherListId = other.id;
      imported = await create(agent, { title: 'Imported', listId: list.id });
    });
    if (imported === undefined) throw new Error('task missing');
    const mine = await create(fx.ctx, { title: 'From the person', listId });
    const structure = await structureSnapshot(testDb.db, fx.workspaceId);

    const { response } = await undo(sessionId);

    expect(response.items.map((item) => [item.itemId, item.effect])).toEqual([[imported.id, 'archive']]);
    expect(response.containers).toEqual([
      { kind: 'list', id: listId, name: 'Imported list', effect: 'preserve', reason: 'container_not_empty' },
      { kind: 'list', id: otherListId, name: 'Another list', effect: 'archive', reason: 'created_by_session' },
      { kind: 'folder', id: folderId, name: 'Imported folder', effect: 'preserve', reason: 'container_not_empty' },
      { kind: 'space', id: spaceId, name: 'Imported space', effect: 'preserve', reason: 'container_not_empty' },
    ]);
    expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual({
      ...structure,
      activity: structure.activity + 2,
      idempotencyKeys: structure.idempotencyKeys + 1,
    });
    const after = await core.getHierarchy(fx.ctx);
    const space = after.spaces.find((entry) => entry.id === spaceId);
    expect(space?.lists).toEqual([]);
    expect(space?.folders.flatMap((folder) => folder.lists).map((list) => [list.id, list.openCount])).toEqual([[listId, 1]]);
    expect((await core.listTasks(fx.ctx, { listId })).items.map((task) => task.id)).toEqual([mine.id]);
  });
});

describe('[core:undo-search-and-listing] search, list and "My work" after the undo', () => {
  it('[core:undo-search-and-listing] archived ones leave the list, the search and "My work"; restored ones are found by the old title and not by the session\'s', async () => {
    const today = '2026-11-09';
    const existing = await create(fx.ctx, { title: 'Quarterly report', dueDate: today });
    let imported: TaskOutput | undefined;
    const sessionId = await agentSession(async (agent) => {
      imported = await create(agent, { title: 'Imported comet', dueDate: today });
      await update(agent, existing.id, { title: 'Nebulous spreadsheet' });
    });
    if (imported === undefined) throw new Error('task missing');
    const ids = (items: readonly { id: string }[]) => items.map((item) => item.id);
    expect(ids((await core.searchTasks(fx.ctx, { q: 'comet' })).items)).toEqual([imported.id]);
    expect(ids((await core.searchTasks(fx.ctx, { q: 'nebulous' })).items)).toEqual([existing.id]);
    expect(ids((await core.searchTasks(fx.ctx, { q: 'quarterly' })).items)).toEqual([]);

    await undo(sessionId);

    expect(ids((await core.searchTasks(fx.ctx, { q: 'comet' })).items)).toEqual([]);
    expect(ids((await core.searchTasks(fx.ctx, { q: imported.ref })).items)).toEqual([]);
    expect(ids((await core.searchTasks(fx.ctx, { q: 'nebulous' })).items)).toEqual([]);
    expect(ids((await core.searchTasks(fx.ctx, { q: 'quarterly' })).items)).toEqual([existing.id]);
    const list = await core.listTasks(fx.ctx, { listId: fx.listId });
    expect(list.items.map((item) => [item.id, item.title])).toEqual([[existing.id, 'Quarterly report']]);
    expect(list.total).toBe(1);
    expect(ids((await core.getMyWork(fx.ctx, today, '2026-11-08')).week.items)).toEqual([existing.id]);
  });
});
