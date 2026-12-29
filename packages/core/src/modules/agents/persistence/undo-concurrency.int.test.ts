import type { TaskChanges, TaskOutput } from '@physalis/contracts';
import { agentSessions, items } from '@physalis/db';
import {
  createCoreFixture,
  endSession,
  grantAgentSession,
  idempotencyEntries,
  openTestDb,
  taskState,
  undoActivity,
  waitFor,
  waitingSessions,
  workspaceSnapshot,
  type AgentGrant,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Core } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 30 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for concurrent undo');
});

type AgentCtx = AgentGrant['ctx'];

async function agentSession(run: (agent: AgentCtx) => Promise<void>): Promise<string> {
  const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
  await run(grant.ctx);
  await endSession(core, fx.ctx, grant.sessionId);
  return grant.sessionId;
}

async function create(ctx: AgentCtx | CoreFixture['ctx'], title: string, parentTaskId?: string): Promise<TaskOutput> {
  const input = { listId: fx.listId, title, ...(parentTaskId === undefined ? {} : { parentTaskId }) };
  const { response } = await core.createTask(ctx, input, randomUUID());
  return core.getTask(fx.ctx, response.id);
}

async function update(ctx: AgentCtx | CoreFixture['ctx'], taskId: string, changes: TaskChanges): Promise<number> {
  const current = await core.getTask(fx.ctx, taskId);
  return (await core.updateTask(ctx, { taskId, expectedRevision: current.revision, changes }, randomUUID())).response.revision;
}

function undo(sessionId: string, key: string = randomUUID()) {
  return core.undoAgentSession(fx.ctx, sessionId, key);
}

async function outcomeOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return 'approved';
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
}

async function holdLock(lock: (tx: Transaction) => Promise<unknown>) {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markLocked = () => {};
  const locked = new Promise<void>((resolve) => {
    markLocked = resolve;
  });
  const holder = testDb.db.transaction(async (tx) => {
    await lock(tx);
    markLocked();
    await released;
  });
  await locked;
  return {
    release: async () => {
      release();
      await holder;
    },
  };
}

const holdTask = (taskId: string) => holdLock((tx) => tx.select({ id: items.id }).from(items).where(eq(items.id, taskId)).for('update'));
const holdSession = (sessionId: string) =>
  holdLock((tx) => tx.select({ id: agentSessions.id }).from(agentSessions).where(eq(agentSessions.id, sessionId)).for('update'));

async function waitForWaiting(total: number, description: string): Promise<void> {
  await waitFor(
    async () =>
      (await waitingSessions(testDb.pool, 'transactionid')) +
        (await waitingSessions(testDb.pool, 'tuple')) +
        (await waitingSessions(testDb.pool, 'advisory')) ===
      total,
    { timeoutMs: 10_000, description },
  );
}

describe('[core:undo-idempotent] application idempotency', () => {
  it('[core:undo-idempotent] the repetition returns the stored response with no new effect; the same key with another session is conflict idempotency', async () => {
    const existing = await create(fx.ctx, 'Original');
    let imported: TaskOutput | undefined;
    const sessionId = await agentSession(async (agent) => {
      imported = await create(agent, 'Imported');
      await update(agent, existing.id, { title: 'Of the agent' });
    });
    if (imported === undefined) throw new Error('task missing');

    const first = await undo(sessionId, 'undo-a');
    const snapshot = {
      counts: await workspaceSnapshot(testDb.db, fx.workspaceId),
      tasks: [await taskState(testDb.db, fx.workspaceId, existing.id), await taskState(testDb.db, fx.workspaceId, imported.id)],
    };
    const again = await undo(sessionId, 'undo-a');

    expect(first.replayed).toBe(false);
    expect(again).toEqual({ response: first.response, replayed: true });
    expect({
      counts: await workspaceSnapshot(testDb.db, fx.workspaceId),
      tasks: [await taskState(testDb.db, fx.workspaceId, existing.id), await taskState(testDb.db, fx.workspaceId, imported.id)],
    }).toEqual(snapshot);

    let other: TaskOutput | undefined;
    const otherSession = await agentSession(async (agent) => {
      other = await create(agent, 'From another session');
    });
    if (other === undefined) throw new Error('task missing');
    const before = await workspaceSnapshot(testDb.db, fx.workspaceId);

    expect(await outcomeOf(undo(otherSession, 'undo-a'))).toEqual({ kind: 'conflict', reason: 'idempotency' });

    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
    expect((await taskState(testDb.db, fx.workspaceId, other.id)).archivedAt).toBeNull();
  });

  it('[core:undo-idempotent] 10 simultaneous applications with different keys: each task compensated only once, with no error for the ones that arrive later', async () => {
    const existing = [await create(fx.ctx, 'Existing 1'), await create(fx.ctx, 'Existing 2')];
    const imported: TaskOutput[] = [];
    const sessionId = await agentSession(async (agent) => {
      for (const title of ['Imported 1', 'Imported 2', 'Imported 3', 'Imported 4']) imported.push(await create(agent, title));
      for (const task of existing) await update(agent, task.id, { title: `${task.title} by the agent`, priority: 'high' });
    });
    const touched = [...imported, ...existing];
    const revisions = await Promise.all(touched.map(async (task) => (await taskState(testDb.db, fx.workspaceId, task.id)).revision));

    const results = await Promise.all(Array.from({ length: 10 }, (_, index) => undo(sessionId, `parallel-${String(index)}`)));

    expect(results.every((result) => !result.replayed)).toBe(true);
    const applied = results.filter((result) => result.response.items.length > 0);
    expect(applied).toHaveLength(1);
    expect(applied[0]?.response.items.map((item) => [item.itemId, item.effect])).toEqual([
      ...imported.map((task) => [task.id, 'archive']),
      ...existing.map((task) => [task.id, 'restore']),
    ]);
    for (const result of results.filter((candidate) => candidate.response.items.length === 0)) {
      expect(result.response.alreadyUndone).toBe(touched.length);
    }
    const compensations = await undoActivity(testDb.db, fx.workspaceId);
    expect(compensations.map((entry) => entry.itemId).sort()).toEqual(touched.map((task) => task.id).sort());
    for (const [index, task] of touched.entries()) {
      expect((await taskState(testDb.db, fx.workspaceId, task.id)).revision).toBe((revisions[index] ?? 0) + 1);
    }
    expect((await taskState(testDb.db, fx.workspaceId, existing[0]?.id ?? '')).title).toBe('Existing 1');
    const keys = (await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.operation === 'undo_session');
    expect(keys).toHaveLength(10);
  });

  it('[core:undo-idempotent] 10 simultaneous calls with the same key: one effect, nine repetitions and equal responses', async () => {
    let imported: TaskOutput | undefined;
    const sessionId = await agentSession(async (agent) => {
      imported = await create(agent, 'Imported');
    });
    if (imported === undefined) throw new Error('task missing');

    const results = await Promise.all(Array.from({ length: 10 }, () => undo(sessionId, 'same-key')));

    expect(results.filter((result) => !result.replayed)).toHaveLength(1);
    const [first] = results;
    for (const result of results) expect(result.response).toEqual(first?.response);
    expect(first?.response.items).toEqual([expect.objectContaining({ itemId: imported.id, effect: 'archive' })]);
    expect(await undoActivity(testDb.db, fx.workspaceId)).toHaveLength(1);
    expect((await taskState(testDb.db, fx.workspaceId, imported.id)).revision).toBe(2);
  });
});

describe('[core:undo-concurrent-with-edit] the person\'s edit in parallel with the application', () => {
  it('[core:undo-concurrent-with-edit] the edit goes in first (the undo waits for the session): the task is preserved with the edit', async () => {
    const existing = await create(fx.ctx, 'Original');
    const sessionId = await agentSession(async (agent) => {
      await update(agent, existing.id, { title: 'Of the agent' });
    });
    const holder = await holdSession(sessionId);

    const undoing = undo(sessionId);
    await waitForWaiting(1, 'the undo to wait for the session lock');
    expect(await update(fx.ctx, existing.id, { title: 'My edit' })).toBe(3);
    await holder.release();

    const { response } = await undoing;
    expect(response.items.map((item) => [item.itemId, item.title, item.effect, item.reason])).toEqual([
      [existing.id, 'My edit', 'preserve', 'changed_after_session'],
    ]);
    expect(await taskState(testDb.db, fx.workspaceId, existing.id)).toMatchObject({ title: 'My edit', revision: 3 });
    expect(await undoActivity(testDb.db, fx.workspaceId)).toEqual([]);
  });

  it('[core:undo-concurrent-with-edit] the undo goes in first: the edit with the revision read earlier gets conflict revision, and the task stays restored', async () => {
    const existing = await create(fx.ctx, 'Original');
    const sessionId = await agentSession(async (agent) => {
      await update(agent, existing.id, { title: 'Of the agent' });
    });
    const holder = await holdTask(existing.id);

    const undoing = undo(sessionId);
    await waitForWaiting(1, 'the undo to wait for the task lock');
    const editing = outcomeOf(core.updateTask(fx.ctx, { taskId: existing.id, expectedRevision: 2, changes: { title: 'My edit' } }, 'edit'));
    await waitForWaiting(2, 'the edit to wait behind the undo');
    await holder.release();

    const { response } = await undoing;
    expect(await editing).toEqual({ kind: 'conflict', reason: 'revision' });
    expect(response.items.map((item) => [item.itemId, item.title, item.effect])).toEqual([[existing.id, 'Original', 'restore']]);
    expect(await taskState(testDb.db, fx.workspaceId, existing.id)).toMatchObject({ title: 'Original', revision: 3 });
    expect(await undoActivity(testDb.db, fx.workspaceId)).toHaveLength(1);
  });

  it('[core:undo-concurrent-with-edit] 8 rounds in parallel: either the edit is preserved, or the undo restores and the edit gets conflict; never both silently', async () => {
    for (let round = 0; round < 8; round += 1) {
      const existing = await create(fx.ctx, `Original ${String(round)}`);
      const sessionId = await agentSession(async (agent) => {
        await update(agent, existing.id, { title: `Of the agent ${String(round)}` });
      });
      const compensationsBefore = (await undoActivity(testDb.db, fx.workspaceId)).length;

      const [undone, edited] = await Promise.all([
        undo(sessionId),
        outcomeOf(core.updateTask(fx.ctx, { taskId: existing.id, expectedRevision: 2, changes: { title: `Mine ${String(round)}` } }, randomUUID())),
      ]);

      const [item] = undone.response.items;
      const state = await taskState(testDb.db, fx.workspaceId, existing.id);
      const compensations = (await undoActivity(testDb.db, fx.workspaceId)).length - compensationsBefore;
      if (edited === 'approved') {
        expect(item).toMatchObject({ effect: 'preserve', title: `Mine ${String(round)}` });
        expect(state).toMatchObject({ title: `Mine ${String(round)}`, revision: 3 });
        expect(compensations).toBe(0);
      } else {
        expect(edited).toEqual({ kind: 'conflict', reason: 'revision' });
        expect(item).toMatchObject({ effect: 'restore', title: `Original ${String(round)}` });
        expect(state).toMatchObject({ title: `Original ${String(round)}`, revision: 3 });
        expect(compensations).toBe(1);
      }
    }
  });
});

describe('[core:undo-conflict-later-child] subtask created at the same time as the undo', () => {
  it('[core:undo-conflict-later-child] the undo locks the parent first: the subtask is refused (parent_archived), and none is left under an archived parent', async () => {
    let mother: TaskOutput | undefined;
    const sessionId = await agentSession(async (agent) => {
      mother = await create(agent, 'Imported parent');
    });
    if (mother === undefined) throw new Error('task missing');
    const { tasks } = await workspaceSnapshot(testDb.db, fx.workspaceId);
    const holder = await holdTask(mother.id);

    const undoing = undo(sessionId);
    await waitForWaiting(1, 'the undo to wait for the parent lock');
    const creating = outcomeOf(core.createTask(fx.ctx, { listId: fx.listId, title: 'Mine subtask', parentTaskId: mother.id }, 'sub'));
    await waitForWaiting(2, 'the creation to wait behind the undo');
    await holder.release();

    expect((await undoing).response.items.map((item) => item.effect)).toEqual(['archive']);
    expect(await creating).toEqual({ kind: 'validation', issues: [{ path: ['parentTaskId'], code: 'parent_archived' }] });
    expect((await workspaceSnapshot(testDb.db, fx.workspaceId)).tasks).toBe(tasks);
  });

  it('[core:undo-conflict-later-child] the subtask goes in first (the undo waits for the session): the parent becomes a conflict and stays', async () => {
    let mother: TaskOutput | undefined;
    const sessionId = await agentSession(async (agent) => {
      mother = await create(agent, 'Imported parent');
    });
    if (mother === undefined) throw new Error('task missing');
    const holder = await holdSession(sessionId);

    const undoing = undo(sessionId);
    await waitForWaiting(1, 'the undo to wait for the session lock');
    const daughter = await create(fx.ctx, 'Mine subtask', mother.id);
    await holder.release();

    expect((await undoing).response.items.map((item) => [item.effect, item.reason])).toEqual([['conflict', 'child_created_after']]);
    expect((await taskState(testDb.db, fx.workspaceId, mother.id)).archivedAt).toBeNull();
    expect((await core.listSubtasks(fx.ctx, mother.id)).items.map((item) => item.id)).toEqual([daughter.id]);
  });
});
