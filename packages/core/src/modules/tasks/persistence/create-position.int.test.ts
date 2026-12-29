import type { TaskOutput } from '@physalis/contracts';
import { items, tasks } from '@physalis/db';
import {
  activityOf,
  archiveTask,
  createCoreFixture,
  createTaskViaCore,
  insertTaskRow,
  openTestDb,
  taskState,
  type CoreFixture,
  type TaskState,
  type TestDb,
} from '@physalis/testing';
import { and, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { compareManualOrder, comparePositions, keyBetween } from '../../../shared/domain/index.ts';
import { createTask } from './create-task.ts';
import { getTask } from './read-task.ts';

let testDb: TestDb;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the invalid positions');
});

const INVALID_MAX = '~~';

async function viaCore(title: string, extra: { statusId?: string; parentTaskId?: string } = {}): Promise<TaskOutput> {
  return createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title, ...extra });
}

async function rawRow(title: string, position: string, parentTaskId: string | null = null): Promise<string> {
  const { item } = await insertTaskRow(testDb.db, {
    workspaceId: fx.workspaceId,
    listId: fx.listId,
    statusId: fx.statusIds.notStarted,
    authorActorId: fx.actorId,
    title,
    position,
    parentTaskId,
  });
  return item.id;
}

interface LevelRow {
  id: string;
  title: string;
  statusId: string;
  position: string;
}

async function level(parentTaskId: string | null = null): Promise<LevelRow[]> {
  const rows = await testDb.db
    .select({ id: items.id, title: items.title, statusId: tasks.statusId, position: tasks.position })
    .from(tasks)
    .innerJoin(items, and(eq(items.workspaceId, tasks.workspaceId), eq(items.id, tasks.itemId)))
    .where(
      and(
        eq(tasks.workspaceId, fx.workspaceId),
        eq(tasks.listId, fx.listId),
        parentTaskId === null ? isNull(tasks.parentTaskId) : eq(tasks.parentTaskId, parentTaskId),
      ),
    );
  return rows.sort(compareManualOrder);
}

const titles = (rows: readonly LevelRow[]) => rows.map((row) => row.title);

const withoutPosition = (state: TaskState) => ({ ...state, position: '' });

async function snapshot(ids: readonly string[]) {
  return {
    states: await Promise.all(ids.map((id) => taskState(testDb.db, fx.workspaceId, id))),
    activity: await Promise.all(ids.map((id) => activityOf(testDb.db, fx.workspaceId, id))),
  };
}

describe('[core:create-with-invalid-position] create_task with the highest sibling position invalid', () => {
  it('[core:create-with-invalid-position] rebalances the siblings and creates at the end; the others keep the order, the revision, the updated_at and the activity', async () => {
    const a = await viaCore('A');
    const b = await viaCore('B');
    const doing = await viaCore('In progress', { statusId: fx.statusIds.active });
    const archived = await viaCore('Archived one');
    await archiveTask(testDb.db, archived.id);
    const raw = await rawRow('Raw', INVALID_MAX);
    const child = await viaCore('Child of A', { parentTaskId: a.id });
    const watched = [a.id, b.id, doing.id, archived.id, raw];
    const before = await snapshot(watched);
    const orderBefore = titles(await level());
    const childBefore = await taskState(testDb.db, fx.workspaceId, child.id);
    expect(keyBetween(INVALID_MAX, null)).toBeNull();

    const response = await createTask(testDb.db, fx.ctx, { listId: fx.listId, title: 'New' }, 'create-at-end');

    const created = await getTask(testDb.db, fx.ctx, response.id);
    expect(response).toEqual({ id: created.id, ref: created.ref, revision: 1 });
    expect(created.statusId).toBe(fx.statusIds.notStarted);
    const after = await level();
    expect(titles(after).filter((title) => title !== 'New')).toEqual(orderBefore);
    const column = after.filter((row) => row.statusId === fx.statusIds.notStarted && row.id !== archived.id);
    expect(titles(column)).toEqual(['A', 'B', 'Raw', 'New']);
    expect(new Set(after.map((row) => row.position)).size).toBe(after.length);
    for (const row of after) expect(keyBetween(row.position, null)).not.toBeNull();
    for (const row of after.filter((other) => other.id !== created.id)) {
      expect(comparePositions(row.position, created.position)).toBe(-1);
    }
    const afterWatched = await snapshot(watched);
    expect(afterWatched.states.map(withoutPosition)).toEqual(before.states.map(withoutPosition));
    expect(afterWatched.activity).toEqual(before.activity);
    expect(afterWatched.states[4]?.position).not.toBe(INVALID_MAX);
    expect(await taskState(testDb.db, fx.workspaceId, child.id)).toEqual(childBefore);
    expect((await activityOf(testDb.db, fx.workspaceId, created.id)).map((entry) => entry.operation)).toEqual(['create_task']);
  });

  it('[core:create-with-invalid-position] subtask: rebalances only the children of the parent and creates at the end of them; the top level stays the same', async () => {
    const parent = await viaCore('Parent');
    const sibling = await viaCore('Tia');
    const first = await viaCore('Child 1', { parentTaskId: parent.id });
    const raw = await rawRow('Child raw', INVALID_MAX, parent.id);
    const rootBefore = await level();
    const before = await snapshot([first.id, raw]);

    const response = await createTask(testDb.db, fx.ctx, { listId: fx.listId, title: 'new Child', parentTaskId: parent.id }, 'create-child');

    expect(await level()).toEqual(rootBefore);
    const children = await level(parent.id);
    expect(titles(children)).toEqual(['Child 1', 'Child raw', 'new Child']);
    expect(children.at(-1)?.id).toBe(response.id);
    expect(new Set(children.map((row) => row.position)).size).toBe(3);
    for (const row of children) expect(keyBetween(row.position, null)).not.toBeNull();
    const after = await snapshot([first.id, raw]);
    expect(after.states.map(withoutPosition)).toEqual(before.states.map(withoutPosition));
    expect(after.activity).toEqual(before.activity);
    expect((await taskState(testDb.db, fx.workspaceId, sibling.id)).revision).toBe(1);
  });

  it('[core:create-with-invalid-position] 6 simultaneous create_task calls: one rebalances, and all go in at the end with distinct and valid keys', async () => {
    await viaCore('A');
    const raw = await rawRow('Raw', INVALID_MAX);
    const before = await snapshot([raw]);
    const names = Array.from({ length: 6 }, (_, index) => `New ${String(index + 1)}`);

    const results = await Promise.allSettled(
      names.map((title, index) => createTask(testDb.db, fx.ctx, { listId: fx.listId, title }, `simultaneous-${String(index)}`)),
    );

    expect(results.map((result) => result.status)).toEqual(names.map(() => 'fulfilled'));
    const after = await level();
    expect(titles(after).slice(0, 2)).toEqual(['A', 'Raw']);
    expect(new Set(titles(after).slice(2))).toEqual(new Set(names));
    expect(new Set(after.map((row) => row.position)).size).toBe(after.length);
    for (const row of after) expect(keyBetween(row.position, null)).not.toBeNull();
    const afterRaw = await snapshot([raw]);
    expect(afterRaw.states.map(withoutPosition)).toEqual(before.states.map(withoutPosition));
    expect(afterRaw.activity).toEqual([[]]);
  });

  it('[core:create-with-invalid-position] with a valid highest position it does not rebalance: an invalid position in the middle stays as it is', async () => {
    const a = await viaCore('A');
    const raw = await rawRow('Raw at the start', '!!');

    const response = await createTask(testDb.db, fx.ctx, { listId: fx.listId, title: 'B' }, 'without-rebalance');

    expect((await taskState(testDb.db, fx.workspaceId, raw)).position).toBe('!!');
    expect((await taskState(testDb.db, fx.workspaceId, a.id)).position).toBe('a0');
    expect((await taskState(testDb.db, fx.workspaceId, response.id)).position).toBe('a1');
  });
});
