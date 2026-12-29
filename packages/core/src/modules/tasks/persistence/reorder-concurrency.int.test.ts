import { ListId, WorkspaceId, type ReorderTaskInput, type TaskOutput } from '@physalis/contracts';
import { items, tasks } from '@physalis/db';
import {
  activityOf,
  createCoreFixture,
  createTaskViaCore,
  idempotencyEntries,
  openTestDb,
  taskState,
  waitFor,
  waitingSessions,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createTask } from './create-task.ts';
import { listTasks } from './list-tasks.ts';
import { reorderTask, reorderTaskOutcome } from './reorder-task.ts';
import { lockListPositions } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 30 });
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db);
});

async function createTasks(titles: readonly string[]): Promise<TaskOutput[]> {
  const created: TaskOutput[] = [];
  for (const title of titles) created.push(await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title }));
  return created;
}

function move(task: TaskOutput, beforeTaskId: string | null, afterTaskId: string | null): ReorderTaskInput {
  return { taskId: task.id, expectedRevision: task.revision, beforeTaskId, afterTaskId };
}

function outcomeOf(result: PromiseSettledResult<unknown>): unknown {
  if (result.status === 'fulfilled') return 'approved';
  return result.reason instanceof DomainFailure ? result.reason.error : result.reason;
}

async function order(): Promise<string[]> {
  const page = await listTasks(testDb.db, fx.ctx, { listId: fx.listId, limit: 100 });
  return page.items.map((item) => item.title);
}

async function positions(): Promise<string[]> {
  const rows = await testDb.db
    .select({ position: tasks.position })
    .from(tasks)
    .where(and(eq(tasks.workspaceId, fx.workspaceId), eq(tasks.listId, fx.listId), isNull(tasks.parentTaskId)));
  return rows.map((row) => row.position);
}

async function holdListPositions() {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markLocked = () => {};
  const locked = new Promise<void>((resolve) => {
    markLocked = resolve;
  });
  const holder = testDb.db.transaction(async (tx) => {
    await lockListPositions(tx, WorkspaceId.parse(fx.workspaceId), ListId.parse(fx.listId));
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

async function holdTaskRow(taskId: string) {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markLocked = () => {};
  const locked = new Promise<void>((resolve) => {
    markLocked = resolve;
  });
  const holder = testDb.db.transaction(async (tx) => {
    await tx.select({ id: items.id }).from(items).where(eq(items.id, taskId)).for('update');
    markLocked();
    await released;
    await tx.update(items).set({ revision: sql`${items.revision} + 1` }).where(eq(items.id, taskId));
  });
  await locked;
  return {
    bumpAndRelease: async () => {
      release();
      await holder;
    },
  };
}

describe('[core:reorder-revision-conflict] revision checked after the lock', () => {
  it('[core:reorder-revision-conflict] with the task locked by another write that raises the revision, the reorder waits for the lock, reads the new revision and gets a conflict', async () => {
    const [a, b] = await createTasks(['A', 'B']);
    if (a === undefined || b === undefined) throw new Error('tasks missing');
    const holder = await holdTaskRow(b.id);

    const racing = Promise.allSettled([reorderTask(testDb.db, fx.ctx, move(b, null, a.id), 'waiting-for-lock')]);
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) === 1, {
      timeoutMs: 10_000,
      description: 'the reorder waits for the task lock',
    });
    await holder.bumpAndRelease();

    expect((await racing).map(outcomeOf)).toEqual([{ kind: 'conflict', reason: 'revision' }]);
    expect(await order()).toEqual(['A', 'B']);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.key === 'waiting-for-lock')).toEqual([]);
  });
});

describe('[core:idempotent-reorder] idempotency of reorder_task', () => {
  it('[core:idempotent-reorder] a repeat returns the stored response, even after the task changed, with no new effect', async () => {
    const [a, b, c] = await createTasks(['A', 'B', 'C']);
    if (a === undefined || b === undefined || c === undefined) throw new Error('tasks missing');
    const request = move(c, null, a.id);
    const first = await reorderTaskOutcome(testDb.db, fx.ctx, request, 'repeated');
    await reorderTask(testDb.db, fx.ctx, { ...move(c, b.id, null), expectedRevision: 2 }, 'after');

    const again = await reorderTaskOutcome(testDb.db, fx.ctx, request, 'repeated');

    expect(first).toEqual({ response: { id: c.id, ref: c.ref, statusId: fx.statusIds.notStarted, revision: 2, spawnedRef: null }, replayed: false });
    expect(again).toEqual({ response: first.response, replayed: true });
    expect(await reorderTaskOutcome(testDb.db, { ...fx.ctx, traceId: 'e'.repeat(32) }, request, 'repeated')).toEqual(again);
    expect(await order()).toEqual(['A', 'B', 'C']);
    expect((await taskState(testDb.db, fx.workspaceId, c.id)).revision).toBe(3);
    expect((await activityOf(testDb.db, fx.workspaceId, c.id)).map((entry) => entry.operation)).toEqual(['create_task', 'reorder_task', 'reorder_task']);
  });

  it('[core:idempotent-reorder] the same key with another request (another neighbor or another status) is conflict idempotency, writing nothing', async () => {
    const [a, b] = await createTasks(['A', 'B']);
    if (a === undefined || b === undefined) throw new Error('tasks missing');
    await reorderTask(testDb.db, fx.ctx, move(b, null, a.id), 'diverging');
    const before = { a: await taskState(testDb.db, fx.workspaceId, a.id), b: await taskState(testDb.db, fx.workspaceId, b.id) };
    const keys = await idempotencyEntries(testDb.db, fx.workspaceId);

    const results = await Promise.allSettled([
      reorderTask(testDb.db, fx.ctx, move(b, a.id, null), 'diverging'),
      reorderTask(testDb.db, fx.ctx, { ...move(b, null, a.id), statusId: fx.statusIds.active }, 'diverging'),
    ]);

    expect(results.map(outcomeOf)).toEqual([
      { kind: 'conflict', reason: 'idempotency' },
      { kind: 'conflict', reason: 'idempotency' },
    ]);
    expect({ a: await taskState(testDb.db, fx.workspaceId, a.id), b: await taskState(testDb.db, fx.workspaceId, b.id) }).toEqual(before);
    expect(await idempotencyEntries(testDb.db, fx.workspaceId)).toEqual(keys);
  });

  it('[core:idempotent-reorder] 10 simultaneous calls with the same key: one effect, one activity, one extra revision and identical responses', async () => {
    const [a, b, c] = await createTasks(['A', 'B', 'C']);
    if (a === undefined || b === undefined || c === undefined) throw new Error('tasks missing');
    const request = move(a, b.id, c.id);

    const outcomes = await Promise.all(Array.from({ length: 10 }, () => reorderTaskOutcome(testDb.db, fx.ctx, request, 'same-key')));

    const expected = { id: a.id, ref: a.ref, statusId: fx.statusIds.notStarted, revision: 2, spawnedRef: null };
    for (const outcome of outcomes) expect(outcome.response).toEqual(expected);
    expect(outcomes.filter((outcome) => !outcome.replayed)).toHaveLength(1);
    expect(await order()).toEqual(['B', 'A', 'C']);
    expect((await taskState(testDb.db, fx.workspaceId, a.id)).revision).toBe(2);
    expect((await activityOf(testDb.db, fx.workspaceId, a.id)).map((entry) => entry.operation)).toEqual(['create_task', 'reorder_task']);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.key === 'same-key')).toEqual([
      { actorId: fx.actorId, operation: 'reorder_task', key: 'same-key', response: expected },
    ]);
  });
});

describe('[core:concurrent-reorder] simultaneous position writes in the same list', () => {
  it('[core:concurrent-reorder] 10 reorder_task calls for different tasks right after the same neighbor, together with create_task: all go in, the positions are distinct and the order is total, with no deadlock', async () => {
    const titles = Array.from({ length: 10 }, (_, index) => `T${String(index + 1)}`);
    const movers = await createTasks(titles);
    const [anchor, next] = await createTasks(['X', 'Y']);
    if (anchor === undefined || next === undefined) throw new Error('neighbors missing');

    const results = await Promise.allSettled([
      ...movers.map((task, index) => reorderTask(testDb.db, fx.ctx, move(task, anchor.id, next.id), `move-${String(index)}`)),
      ...['New 1', 'New 2', 'New 3'].map((title) => createTask(testDb.db, fx.ctx, { listId: fx.listId, title }, `create-${title.replace(' ', '-')}`)),
    ]);

    expect(results.map(outcomeOf)).toEqual(results.map(() => 'approved'));
    const final = await order();
    expect(final).toHaveLength(15);
    expect(final[0]).toBe('X');
    expect(new Set(final.slice(1, 11))).toEqual(new Set(titles));
    expect(final[11]).toBe('Y');
    expect(new Set(final.slice(12))).toEqual(new Set(['New 1', 'New 2', 'New 3']));
    const stored = await positions();
    expect(new Set(stored).size).toBe(stored.length);
    for (const task of movers) expect((await taskState(testDb.db, fx.workspaceId, task.id)).revision).toBe(2);
  });

  it('[core:concurrent-reorder] reorder_task and create_task wait for the same list position lock and, once it is released, write distinct positions', async () => {
    const [a, b] = await createTasks(['A', 'B']);
    if (a === undefined || b === undefined) throw new Error('tasks missing');
    const holder = await holdListPositions();

    const racing = Promise.allSettled([
      reorderTask(testDb.db, fx.ctx, move(a, b.id, null), 'waiting-to-reorder'),
      createTask(testDb.db, fx.ctx, { listId: fx.listId, title: 'C' }, 'waiting-to-create'),
    ]);
    await waitFor(async () => (await waitingSessions(testDb.pool, 'advisory')) === 2, {
      timeoutMs: 10_000,
      description: "the two writes wait for the list's position lock",
    });
    expect(await order()).toEqual(['A', 'B']);
    await holder.release();

    expect((await racing).map(outcomeOf)).toEqual(['approved', 'approved']);
    const final = await order();
    expect(final).toHaveLength(3);
    expect(final.indexOf('B')).toBeLessThan(final.indexOf('A'));
    const stored = await positions();
    expect(new Set(stored).size).toBe(3);
  });
});
