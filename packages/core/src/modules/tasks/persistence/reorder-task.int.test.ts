import { TaskId, type ReorderTaskInput, type TaskOutput } from '@physalis/contracts';
import { tasks } from '@physalis/db';
import {
  activityOf,
  addStatus,
  archiveTask,
  createCoreFixture,
  createList,
  createTaskViaCore,
  deleteTask,
  grantAgentSession,
  idempotencyEntries,
  insertTaskRow,
  openTestDb,
  sessionUsage,
  setTaskPosition,
  taskState,
  workspaceSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { asc, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { POSITION_MAX_LENGTH } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { getTask } from './read-task.ts';
import { listSubtasks } from './list-subtasks.ts';
import { listTasks } from './list-tasks.ts';
import { reorderTask, reorderTaskOutcome } from './reorder-task.ts';

let testDb: TestDb;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db);
});

type Tasks = (title: string) => TaskOutput;

async function createTasks(titles: readonly string[], extra: { statusId?: string; parentTaskId?: string; ctx?: CoreFixture } = {}): Promise<Tasks> {
  const owner = extra.ctx ?? fx;
  const created = new Map<string, TaskOutput>();
  for (const title of titles) {
    created.set(
      title,
      await createTaskViaCore(testDb.db, {
        ...owner.ctx,
        listId: owner.listId,
        title,
        ...(extra.statusId === undefined ? {} : { statusId: extra.statusId }),
        ...(extra.parentTaskId === undefined ? {} : { parentTaskId: extra.parentTaskId }),
      }),
    );
  }
  return (title) => {
    const task = created.get(title);
    if (task === undefined) throw new Error(`task ${title} missing`);
    return task;
  };
}

async function column(statusId: string): Promise<string[]> {
  const page = await listTasks(testDb.db, fx.ctx, { listId: fx.listId, filters: { showClosed: true }, limit: 100 });
  return page.items.filter((item) => item.statusId === statusId).map((item) => item.title);
}

async function everything(workspaceId = fx.workspaceId) {
  const ids = await testDb.db.select({ id: tasks.itemId }).from(tasks).where(eq(tasks.workspaceId, workspaceId)).orderBy(asc(tasks.itemId));
  return {
    tasks: await Promise.all(ids.map(({ id }) => taskState(testDb.db, workspaceId, id))),
    counts: await workspaceSnapshot(testDb.db, workspaceId),
    keys: await idempotencyEntries(testDb.db, workspaceId),
  };
}

function move(task: TaskOutput, beforeTaskId: string | null, afterTaskId: string | null, statusId?: string): ReorderTaskInput {
  return { taskId: task.id, expectedRevision: task.revision, beforeTaskId, afterTaskId, ...(statusId === undefined ? {} : { statusId }) };
}

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error instanceof DomainFailure ? error.error : error;
  }
  throw new Error('should refuse');
}

function byBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

describe('[core:reorder-in-column] reorder within the column', () => {
  it('[core:reorder-in-column] between two neighbors: the task lands between them, the revision goes up by one and only it changes', async () => {
    const t = await createTasks(['A', 'B', 'C', 'D']);
    const others = await Promise.all(['A', 'B', 'C'].map((title) => taskState(testDb.db, fx.workspaceId, t(title).id)));
    const before = await taskState(testDb.db, fx.workspaceId, t('D').id);

    const { response, replayed } = await reorderTaskOutcome(testDb.db, fx.ctx, move(t('D'), t('A').id, t('B').id), 'move-d');

    expect(replayed).toBe(false);
    expect(response).toEqual({ id: t('D').id, ref: t('D').ref, statusId: fx.statusIds.notStarted, revision: 2, spawnedRef: null });
    expect(await column(fx.statusIds.notStarted)).toEqual(['A', 'D', 'B', 'C']);
    const after = await taskState(testDb.db, fx.workspaceId, t('D').id);
    expect(after).toEqual({ ...before, revision: 2, position: after.position, updatedAt: after.updatedAt });
    expect(after.updatedAt.getTime()).toBeGreaterThanOrEqual(before.updatedAt.getTime());
    expect(byBytes('a0', after.position)).toBe(-1);
    expect(byBytes(after.position, 'a1')).toBe(-1);
    expect(await Promise.all(['A', 'B', 'C'].map((title) => taskState(testDb.db, fx.workspaceId, t(title).id)))).toEqual(others);
  });

  it('[core:reorder-in-column] to the top (only after), to the end (no neighbors) and right after one (only before)', async () => {
    const t = await createTasks(['A', 'B', 'C', 'D']);

    await reorderTask(testDb.db, fx.ctx, move(t('D'), null, t('A').id), 'to-the-top');
    expect(await column(fx.statusIds.notStarted)).toEqual(['D', 'A', 'B', 'C']);

    await reorderTask(testDb.db, fx.ctx, move(t('A'), null, null), 'to-the-end');
    expect(await column(fx.statusIds.notStarted)).toEqual(['D', 'B', 'C', 'A']);

    await reorderTask(testDb.db, fx.ctx, move(t('B'), t('C').id, null), 'after-c');
    expect(await column(fx.statusIds.notStarted)).toEqual(['D', 'C', 'B', 'A']);
  });

  it('[core:reorder-in-column] the activity stores the operation, the status before and after, the requested neighbors and the trace_id, without title or description', async () => {
    const t = await createTasks(['Confidential alpha', 'Confidential beta', 'Confidential gamma']);
    const traceId = 'f'.repeat(32);

    await reorderTask(testDb.db, { ...fx.ctx, traceId }, move(t('Confidential gamma'), t('Confidential alpha').id, t('Confidential beta').id), 'com-trace');

    const entries = await activityOf(testDb.db, fx.workspaceId, t('Confidential gamma').id);
    expect(entries.map((entry) => entry.operation)).toEqual(['create_task', 'reorder_task']);
    expect(entries[1]).toEqual({
      actorId: fx.actorId,
      operation: 'reorder_task',
      before: { statusId: fx.statusIds.notStarted },
      after: { statusId: fx.statusIds.notStarted, beforeTaskId: t('Confidential alpha').id, afterTaskId: t('Confidential beta').id },
      revision: 2,
      traceId,
    });
    expect(JSON.stringify(entries[1])).not.toContain('confidential');
  });

  it('[core:reorder-in-column] subtasks reorder among the siblings of the same parent, without touching the top-level tasks', async () => {
    const top = await createTasks(['Parent', 'Loose']);
    const s = await createTasks(['S1', 'S2', 'S3'], { parentTaskId: top('Parent').id });
    const before = await Promise.all(['Parent', 'Loose'].map((title) => taskState(testDb.db, fx.workspaceId, top(title).id)));

    await reorderTask(testDb.db, fx.ctx, move(s('S3'), null, s('S1').id), 'sub-top');

    expect((await listSubtasks(testDb.db, fx.ctx, top('Parent').id)).items.map((item) => item.title)).toEqual(['S3', 'S1', 'S2']);
    expect(await column(fx.statusIds.notStarted)).toEqual(['Parent', 'Loose']);
    expect(await Promise.all(['Parent', 'Loose'].map((title) => taskState(testDb.db, fx.workspaceId, top(title).id)))).toEqual(before);
  });
});

describe('[core:move-between-columns] move to another status', () => {
  it('[core:move-between-columns] status and position change together, with a single revision and one activity', async () => {
    const todo = await createTasks(['A', 'B', 'C']);
    const doing = await createTasks(['X', 'Y'], { statusId: fx.statusIds.active });

    const { response } = await reorderTaskOutcome(testDb.db, fx.ctx, move(todo('B'), doing('X').id, doing('Y').id, fx.statusIds.active), 'move-b');

    expect(response).toEqual({ id: todo('B').id, ref: todo('B').ref, statusId: fx.statusIds.active, revision: 2, spawnedRef: null });
    expect(await column(fx.statusIds.notStarted)).toEqual(['A', 'C']);
    expect(await column(fx.statusIds.active)).toEqual(['X', 'B', 'Y']);
    expect(await taskState(testDb.db, fx.workspaceId, todo('B').id)).toMatchObject({ statusId: fx.statusIds.active, revision: 2 });
    const entries = await activityOf(testDb.db, fx.workspaceId, todo('B').id);
    expect(entries.map((entry) => [entry.operation, entry.revision, entry.before, entry.after])).toEqual([
      ['create_task', 1, null, expect.anything()],
      [
        'reorder_task',
        2,
        { statusId: fx.statusIds.notStarted },
        { statusId: fx.statusIds.active, beforeTaskId: doing('X').id, afterTaskId: doing('Y').id },
      ],
    ]);
    expect((await getTask(testDb.db, fx.ctx, todo('B').id)).statusId).toBe(fx.statusIds.active);
  });

  it('[core:move-between-columns] to an empty column, with no neighbors, and back to the top of the source column', async () => {
    const t = await createTasks(['A', 'B']);

    await reorderTask(testDb.db, fx.ctx, move(t('B'), null, null, fx.statusIds.closed), 'to-closed');
    expect(await column(fx.statusIds.closed)).toEqual(['B']);

    await reorderTask(testDb.db, fx.ctx, { ...move(t('B'), null, t('A').id, fx.statusIds.notStarted), expectedRevision: 2 }, 'come-back');
    expect(await column(fx.statusIds.notStarted)).toEqual(['B', 'A']);
    expect(await column(fx.statusIds.closed)).toEqual([]);
    expect((await taskState(testDb.db, fx.workspaceId, t('B').id)).revision).toBe(3);
  });

  it('[core:move-between-columns] moving to the same status, but into another gap, is also a change (one revision)', async () => {
    const t = await createTasks(['A', 'B', 'C']);

    const response = await reorderTask(testDb.db, fx.ctx, move(t('A'), t('C').id, null, fx.statusIds.notStarted), 'same-status');

    expect(response.revision).toBe(2);
    expect(await column(fx.statusIds.notStarted)).toEqual(['B', 'C', 'A']);
  });

  it('[core:move-between-columns] a status from another list is validation on statusId; a nonexistent status is not_found; nothing is written', async () => {
    const t = await createTasks(['A']);
    const other = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const before = await everything();

    expect(await errorOf(reorderTask(testDb.db, fx.ctx, move(t('A'), null, null, other.active.id), 'another-list'))).toEqual({
      kind: 'validation',
      issues: [{ path: ['statusId'], code: 'status_outside_list' }],
    });
    expect(await errorOf(reorderTask(testDb.db, fx.ctx, move(t('A'), null, null, randomUUID()), 'status-nonexistent'))).toEqual({
      kind: 'not_found',
      resource: 'status',
    });
    expect(await everything()).toEqual(before);
  });
});

describe('[core:reorder-no-effect] drop in the same place', () => {
  it('[core:reorder-no-effect] the revision does not go up, nothing changes or enters the activity, but the response stays stored under the key', async () => {
    const t = await createTasks(['A', 'B', 'C']);
    const before = await everything();

    const requests = [
      move(t('B'), t('A').id, null),
      move(t('B'), null, t('C').id),
      move(t('B'), t('A').id, t('C').id, fx.statusIds.notStarted),
    ];
    for (const [index, request] of requests.entries()) {
      expect(await reorderTaskOutcome(testDb.db, fx.ctx, request, `stuck-${String(index)}`)).toEqual({
        response: { id: t('B').id, ref: t('B').ref, statusId: fx.statusIds.notStarted, revision: 1, spawnedRef: null },
        replayed: false,
      });
    }

    const after = await everything();
    expect(after.tasks).toEqual(before.tasks);
    expect(after.counts).toEqual({ ...before.counts, idempotencyKeys: before.counts.idempotencyKeys + 3 });
    expect(after.keys.filter((key) => key.operation === 'reorder_task').map((key) => key.response)).toEqual(
      requests.map(() => ({ id: t('B').id, ref: t('B').ref, statusId: fx.statusIds.notStarted, revision: 1, spawnedRef: null })),
    );
    expect((await activityOf(testDb.db, fx.workspaceId, t('B').id)).map((entry) => entry.operation)).toEqual(['create_task']);
    expect((await reorderTaskOutcome(testDb.db, fx.ctx, requests[0] ?? move(t('B'), null, null), 'stuck-0')).replayed).toBe(true);
  });

  it('[core:reorder-no-effect] in the same place, between neighbors with the same position: does not rebalance or change anything', async () => {
    const rows = await Promise.all(
      [0, 1, 2].map((index) =>
        insertTaskRow(testDb.db, {
          workspaceId: fx.workspaceId,
          listId: fx.listId,
          statusId: fx.statusIds.notStarted,
          authorActorId: fx.actorId,
          ref: `TASK-${String(900 + index)}`,
        }),
      ),
    );
    const ids = rows.map((row) => row.item.id).sort();
    const [first, middle, last] = ids;
    if (first === undefined || middle === undefined || last === undefined) throw new Error('rows missing');
    const before = await everything();
    const current = await getTask(testDb.db, fx.ctx, middle);

    const response = await reorderTask(testDb.db, fx.ctx, move(current, first, last), 'stopped-at-tie');

    expect(response.revision).toBe(1);
    expect((await everything()).tasks).toEqual(before.tasks);
  });
});

describe('[core:reorder-revision-conflict] expected revision', () => {
  it('[core:reorder-revision-conflict] a mismatched revision is conflict revision, writes nothing and does not hold the key', async () => {
    const t = await createTasks(['A', 'B', 'C']);
    await reorderTask(testDb.db, fx.ctx, move(t('C'), null, t('A').id), 'first');
    const before = await everything();

    const stale = move(t('B'), null, null);
    expect(await errorOf(reorderTask(testDb.db, fx.ctx, { ...stale, taskId: t('C').id }, 'stale'))).toEqual({ kind: 'conflict', reason: 'revision' });
    expect(await everything()).toEqual(before);

    expect(await reorderTask(testDb.db, fx.ctx, { ...stale, taskId: t('C').id, expectedRevision: 2 }, 'stale')).toMatchObject({ revision: 3 });
    expect(await column(fx.statusIds.notStarted)).toEqual(['A', 'B', 'C']);
  });

  it('[core:reorder-revision-conflict] repeating a request that already completed returns the stored response before checking the revision', async () => {
    const t = await createTasks(['A', 'B']);
    const request = move(t('B'), null, t('A').id);
    const first = await reorderTask(testDb.db, fx.ctx, request, 'completed');

    expect(await reorderTaskOutcome(testDb.db, fx.ctx, request, 'completed')).toEqual({ response: first, replayed: true });
    expect(await errorOf(reorderTask(testDb.db, fx.ctx, request, 'other-key'))).toEqual({ kind: 'conflict', reason: 'revision' });
  });
});

describe('[core:replay-reorder-no-spawned-ref] stored response from before recurrence', () => {
  it('[core:replay-reorder-no-spawned-ref] a stored response without spawnedRef comes back with spawnedRef null and replayed true, without writing again', async () => {
    const t = await createTasks(['A', 'B']);
    const request = move(t('B'), null, t('A').id);
    const first = await reorderTask(testDb.db, fx.ctx, request, 'no-spawned');
    await testDb.db.execute(sql`update idempotency_keys set response = response - 'spawnedRef' where workspace_id = ${fx.workspaceId} and key = 'no-spawned'`);
    const state = await workspaceSnapshot(testDb.db, fx.workspaceId);

    const replay = await reorderTaskOutcome(testDb.db, fx.ctx, request, 'no-spawned');

    expect(replay).toEqual({ response: { ...first, spawnedRef: null }, replayed: true });
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(state);
  });
});

describe('[core:stale-neighbors] neighbors outside the column', () => {
  it('[core:stale-neighbors] every form of neighbor outside the column gives conflict order, on either side, writing nothing', async () => {
    const t = await createTasks(['A', 'B', 'Archived one', 'Deleted one', 'Another status']);
    await archiveTask(testDb.db, t('Archived one').id);
    await deleteTask(testDb.db, t('Deleted one').id);
    await reorderTask(testDb.db, fx.ctx, move(t('Another status'), null, null, fx.statusIds.active), 'other-status');
    const subtask = await createTasks(['Sub'], { parentTaskId: t('A').id });
    const otherList = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const inOtherList = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: otherList.list.id, title: 'Another list' });
    const otherWorkspace = await createCoreFixture(testDb.db, 'Another workspace');
    const foreign = await createTaskViaCore(testDb.db, { ...otherWorkspace.ctx, listId: otherWorkspace.listId, title: 'From outside' });
    const outside = [randomUUID(), foreign.id, t('Archived one').id, t('Deleted one').id, inOtherList.id, subtask('Sub').id, t('Another status').id];
    const before = await everything();
    const beforeForeign = await everything(otherWorkspace.workspaceId);

    for (const neighbor of outside) {
      for (const [beforeTaskId, afterTaskId] of [
        [neighbor, null],
        [null, neighbor],
        [t('A').id, neighbor],
        [neighbor, t('A').id],
      ] as const) {
        expect(await errorOf(reorderTask(testDb.db, fx.ctx, move(t('B'), beforeTaskId, afterTaskId), randomUUID()))).toEqual({
          kind: 'conflict',
          reason: 'order',
        });
      }
    }
    expect(await everything()).toEqual(before);
    expect(await everything(otherWorkspace.workspaceId)).toEqual(beforeForeign);
  });

  it('[core:stale-neighbors] `before` coming after `after` in the column is conflict order; neighbors in the right order, even if not adjacent, are valid', async () => {
    const t = await createTasks(['A', 'B', 'C', 'D']);
    const before = await everything();

    expect(await errorOf(reorderTask(testDb.db, fx.ctx, move(t('D'), t('C').id, t('A').id), 'inverted'))).toEqual({ kind: 'conflict', reason: 'order' });
    expect(await everything()).toEqual(before);

    await reorderTask(testDb.db, fx.ctx, move(t('D'), t('A').id, t('C').id), 'not-adjacent');
    expect(await column(fx.statusIds.notStarted)).toEqual(['A', 'D', 'B', 'C']);
  });

  it('[core:stale-neighbors] another person put a task between the requested neighbors: not a conflict, and the task lands right after `before`', async () => {
    const t = await createTasks(['A', 'B', 'C', 'D']);
    await reorderTask(testDb.db, fx.ctx, move(t('C'), t('A').id, t('B').id), 'another-write');
    expect(await column(fx.statusIds.notStarted)).toEqual(['A', 'C', 'B', 'D']);

    await reorderTask(testDb.db, fx.ctx, move(t('D'), t('A').id, t('B').id), 'stale-screen');

    expect(await column(fx.statusIds.notStarted)).toEqual(['A', 'D', 'C', 'B']);
  });

  it('[core:stale-neighbors] a task created at the end after the read also does not get in the way of dropping at the end, pointing at the last one seen', async () => {
    const t = await createTasks(['A', 'B']);
    await createTasks(['New']);

    await reorderTask(testDb.db, fx.ctx, move(t('A'), t('B').id, null), 'after-last-view');

    expect(await column(fx.statusIds.notStarted)).toEqual(['B', 'A', 'New']);
  });
});

describe('[core:key-collision] siblings with the same position', () => {
  it('[core:key-collision] reordering between two siblings with the same position works, rebalancing without changing the order of the others', async () => {
    const rows = await Promise.all(
      [0, 1, 2, 3].map((index) =>
        insertTaskRow(testDb.db, {
          workspaceId: fx.workspaceId,
          listId: fx.listId,
          statusId: fx.statusIds.notStarted,
          authorActorId: fx.actorId,
          title: `Tie ${String(index)}`,
          ref: `TASK-${String(900 + index)}`,
        }),
      ),
    );
    const byId = [...rows].sort((a, b) => (a.item.id < b.item.id ? -1 : 1)).map((row) => row.item.title);
    const [first, second, third, fourth] = byId;
    if (first === undefined || second === undefined || third === undefined || fourth === undefined) throw new Error('rows missing');
    const id = (title: string) => rows.find((row) => row.item.title === title)?.item.id ?? '';
    expect(await column(fx.statusIds.notStarted)).toEqual([first, second, third, fourth]);
    const moving = await getTask(testDb.db, fx.ctx, id(fourth));

    const response = await reorderTask(testDb.db, fx.ctx, move(moving, id(first), id(second)), 'between-tied');

    expect(response.revision).toBe(2);
    expect(await column(fx.statusIds.notStarted)).toEqual([first, fourth, second, third]);
    const states = await Promise.all([first, second, third, fourth].map((title) => taskState(testDb.db, fx.workspaceId, id(title))));
    expect(new Set(states.map((state) => state.position)).size).toBe(4);
    expect(states.map((state) => state.revision)).toEqual([1, 1, 1, 2]);
    for (const title of [first, second, third]) {
      expect(await activityOf(testDb.db, fx.workspaceId, id(title))).toEqual([]);
    }
  });

  it('[core:key-collision] neighbors whose positions are not valid keys (imported data) also rebalance, preserving the order', async () => {
    const t = await createTasks(['A', 'B', 'C']);
    await setTaskPosition(testDb.db, t('A').id, '!!');
    await setTaskPosition(testDb.db, t('B').id, '!~');

    await reorderTask(testDb.db, fx.ctx, move(t('C'), t('A').id, t('B').id), 'between-invalid');

    expect(await column(fx.statusIds.notStarted)).toEqual(['A', 'C', 'B']);
    expect((await taskState(testDb.db, fx.workspaceId, t('A').id)).position).toBe('a0');
  });
});

describe('[core:rebalancing-no-revision] key too long', () => {
  it('[core:rebalancing-no-revision] rebalances the siblings with the order preserved, without changing the revision, updated_at or activity of the others', async () => {
    const todo = await createTasks(['A', 'B', 'C', 'D']);
    const doing = await createTasks(['X', 'Y'], { statusId: fx.statusIds.active });
    const archived = await createTasks(['Archived one']);
    await archiveTask(testDb.db, archived('Archived one').id);
    const subtasks = await createTasks(['S1', 'S2'], { parentTaskId: todo('A').id });
    const long = `a0${'V'.repeat(POSITION_MAX_LENGTH - 2)}`;
    await setTaskPosition(testDb.db, todo('B').id, long);
    await setTaskPosition(testDb.db, todo('C').id, `${long}1`);
    const watched = [todo('A'), todo('B'), todo('C'), doing('X'), doing('Y'), archived('Archived one'), subtasks('S1'), subtasks('S2')];
    const before = await Promise.all(watched.map((task) => taskState(testDb.db, fx.workspaceId, task.id)));
    const activityBefore = await Promise.all(watched.map((task) => activityOf(testDb.db, fx.workspaceId, task.id)));

    await reorderTask(testDb.db, fx.ctx, move(todo('D'), todo('B').id, todo('C').id), 'long-key');

    expect(await column(fx.statusIds.notStarted)).toEqual(['A', 'B', 'D', 'C']);
    expect(await column(fx.statusIds.active)).toEqual(['X', 'Y']);
    const after = await Promise.all(watched.map((task) => taskState(testDb.db, fx.workspaceId, task.id)));
    expect(after.map((state) => ({ ...state, position: '' }))).toEqual(before.map((state) => ({ ...state, position: '' })));
    for (const state of [...after, await taskState(testDb.db, fx.workspaceId, todo('D').id)]) {
      expect(state.position.length).toBeLessThanOrEqual(3);
    }
    expect(await Promise.all(watched.map((task) => activityOf(testDb.db, fx.workspaceId, task.id)))).toEqual(activityBefore);
    expect(after.slice(6).map((state) => state.position)).toEqual(before.slice(6).map((state) => state.position));
    const [a, b, c] = after;
    const archivedAfter = after[5];
    if (a === undefined || b === undefined || c === undefined || archivedAfter === undefined) throw new Error('states missing');
    expect(byBytes(c.position, archivedAfter.position)).toBe(-1);
    expect(byBytes(a.position, b.position)).toBe(-1);
  });
});

describe('[core:reorder-cross-workspace] separate workspaces', () => {
  it('[core:reorder-cross-workspace] a task from another workspace is not_found; a status from another workspace is not_found; an outside neighbor is conflict order', async () => {
    const t = await createTasks(['A', 'B']);
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const foreign = await createTaskViaCore(testDb.db, { ...other.ctx, listId: other.listId, title: 'From outside' });
    const mine = await everything();
    const theirs = await everything(other.workspaceId);

    expect(await errorOf(reorderTask(testDb.db, fx.ctx, move(foreign, null, null), 'task-from-outside'))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await errorOf(reorderTask(testDb.db, fx.ctx, move(t('A'), null, null, other.statusIds.active), 'status-from-outside'))).toEqual({
      kind: 'not_found',
      resource: 'status',
    });
    expect(await errorOf(reorderTask(testDb.db, fx.ctx, move(t('A'), foreign.id, null), 'neighbor-from-outside'))).toEqual({ kind: 'conflict', reason: 'order' });
    expect(await errorOf(reorderTask(testDb.db, other.ctx, move(t('A'), null, null), 'other-side'))).toEqual({ kind: 'not_found', resource: 'task' });

    expect(await everything()).toEqual(mine);
    expect(await everything(other.workspaceId)).toEqual(theirs);
  });

  it('[core:reorder-cross-workspace] an actor from another workspace in this context is forbidden, without reserving a key', async () => {
    const t = await createTasks(['A', 'B']);
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const before = await everything();

    expect(await errorOf(reorderTask(testDb.db, { workspaceId: fx.workspaceId, actorId: other.actorId }, move(t('B'), null, t('A').id), 'intruder'))).toEqual({
      kind: 'forbidden',
    });
    expect(await everything()).toEqual(before);
  });

  it('[core:reorder-cross-workspace] an archived, deleted or nonexistent task is not_found, as if it did not exist', async () => {
    const t = await createTasks(['A', 'Archived one', 'Deleted one']);
    await archiveTask(testDb.db, t('Archived one').id);
    await deleteTask(testDb.db, t('Deleted one').id);
    const before = await everything();

    for (const task of [t('Archived one'), t('Deleted one'), { ...t('A'), id: TaskId.parse(randomUUID()) }]) {
      expect(await errorOf(reorderTask(testDb.db, fx.ctx, move(task, null, null), randomUUID()))).toEqual({ kind: 'not_found', resource: 'task' });
    }
    expect(await everything()).toEqual(before);
  });
});

describe('[core:reorder-agent-refused] an agent does not reorder in v0.0', () => {
  it('[core:reorder-agent-refused] an agent with an active session gets forbidden, without reserving the key, without charging the session and without changing anything', async () => {
    const t = await createTasks(['A', 'B']);
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const usage = await sessionUsage(testDb.db, grant.sessionId);
    const before = await everything();

    expect(await errorOf(reorderTask(testDb.db, { ...grant.ctx, sessionId: grant.sessionId }, move(t('B'), null, t('A').id), 'agent'))).toEqual({
      kind: 'forbidden',
    });
    expect(await errorOf(reorderTask(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.agentActorId }, move(t('B'), null, t('A').id), 'agent'))).toEqual({
      kind: 'forbidden',
    });
    expect(await errorOf(createCore(testDb.db).reorderTask(grant.ctx, move(t('B'), null, t('A').id), 'agent-through-core', new Date()))).toEqual({
      kind: 'forbidden',
    });

    expect(await everything()).toEqual(before);
    expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(usage);
  });
});

describe('[core:order-in-listing] the new order in reads', () => {
  it('[core:order-in-listing] listTasks with manual ordering shows the new order, including across pages through the cursor', async () => {
    const titles = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
    const t = await createTasks(titles);
    await reorderTask(testDb.db, fx.ctx, move(t('T7'), null, t('T1').id), 'r1');
    await reorderTask(testDb.db, fx.ctx, move(t('T2'), t('T5').id, t('T6').id), 'r2');
    await reorderTask(testDb.db, fx.ctx, move(t('T4'), null, null), 'r3');
    await reorderTask(testDb.db, fx.ctx, move(t('T1'), t('T3').id, null), 'r4');
    const expected = ['T7', 'T3', 'T1', 'T5', 'T2', 'T6', 'T4'];

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await listTasks(testDb.db, fx.ctx, { listId: fx.listId, limit: 2, cursor });
      seen.push(...page.items.map((item) => item.title));
      expect(page.total).toBe(titles.length);
      cursor = page.nextCursor;
    } while (cursor !== null);

    expect(seen).toEqual(expected);
  });

  it('[core:order-in-listing] with an extra status, the list groups by status and orders each group by the new position', async () => {
    const review = await addStatus(testDb.db, { workspaceId: fx.workspaceId, listId: fx.listId, group: 'active', position: 'b0', name: 'Review' });
    const t = await createTasks(['A', 'B', 'C']);
    await reorderTask(testDb.db, fx.ctx, move(t('C'), null, null, review.id), 'to-review');
    await reorderTask(testDb.db, fx.ctx, move(t('A'), null, t('C').id, review.id), 'before-c');

    const page = await listTasks(testDb.db, fx.ctx, { listId: fx.listId, filters: { showClosed: true } });

    expect(page.items.map((item) => [item.title, item.statusId])).toEqual([
      ['B', fx.statusIds.notStarted],
      ['A', review.id],
      ['C', review.id],
    ]);
  });
});
