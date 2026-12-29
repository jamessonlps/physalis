import {
  archiveTask,
  createCoreFixture,
  createTaskViaCore,
  deleteTask,
  openTestDb,
  setTaskPosition,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { listSubtasks } from './list-subtasks.ts';
import { listTasks } from './list-tasks.ts';
import { updateTask } from './update-task.ts';

let testDb: TestDb;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the subtasks');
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

type Extra = Parameters<typeof createTaskViaCore>[1];

function create(title: string, extra: Partial<Extra> = {}) {
  return createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title, ...extra });
}

let keyCounter = 0;
async function close(taskId: string, revision = 1): Promise<void> {
  keyCounter += 1;
  await updateTask(
    testDb.db,
    fx.ctx,
    { taskId, expectedRevision: revision, changes: { statusId: fx.statusIds.closed } },
    `close-sub-${String(keyCounter)}`,
  );
}

describe('[core:subtasks] direct subtasks', () => {
  it('[core:subtasks] returns only the direct subtasks, by position in bytes and id, as summaries with the status group', async () => {
    const parent = await create('Parent');
    const late = await create('Child late', { parentTaskId: parent.id, priority: 'high', dueDate: '2026-12-01' });
    const early = await create('Child early', { parentTaskId: parent.id, statusId: fx.statusIds.active });
    const tieA = await create('Child tie A', { parentTaskId: parent.id });
    const tieB = await create('Child tie B', { parentTaskId: parent.id });
    const otherMother = await create('Another parent');
    await create('Child of another mother', { parentTaskId: otherMother.id });
    await create('Another task loose');
    await setTaskPosition(testDb.db, early.id, 'B0');
    await setTaskPosition(testDb.db, tieA.id, 'a9');
    await setTaskPosition(testDb.db, tieB.id, 'a9');

    const { items } = await listSubtasks(testDb.db, fx.ctx, parent.id);

    expect(items.map((item) => item.title)).toEqual(['Child early', 'Child late', 'Child tie A', 'Child tie B']);
    expect(items[0]).toMatchObject({ parentTaskId: parent.id, listId: fx.listId, statusGroup: 'active', statusId: fx.statusIds.active });
    expect(items[1]).toMatchObject({
      id: late.id,
      ref: late.ref,
      priority: 'high',
      dueDate: '2026-12-01',
      statusGroup: 'not_started',
      revision: 1,
      updatedAt: late.updatedAt,
    });
    expect(JSON.stringify(items)).not.toContain('descriptionMd');
  });

  it('[core:subtasks] each subtask carries the count of its own subtasks (total and closed), without N+1; with a single level, it is zero', async () => {
    const parent = await create('Parent');
    const middle = await create('From the middle', { parentTaskId: parent.id });
    const leaf = await create('Without children', { parentTaskId: parent.id });
    const sisterOpen = await create('Sibling open', { parentTaskId: parent.id });
    const sisterClosed = await create('Sibling closed', { parentTaskId: parent.id });
    await close(sisterClosed.id);

    const { items } = await listSubtasks(testDb.db, fx.ctx, parent.id);

    expect(items.map((item) => [item.id, item.subtasks])).toEqual([
      [middle.id, { total: 0, closed: 0 }],
      [leaf.id, { total: 0, closed: 0 }],
      [sisterOpen.id, { total: 0, closed: 0 }],
      [sisterClosed.id, { total: 0, closed: 0 }],
    ]);
    const page = await listTasks(testDb.db, fx.ctx, { listId: fx.listId });
    expect(page.items.map((item) => [item.title, item.subtasks])).toEqual([['Parent', { total: 4, closed: 1 }]]);
  });

  it('[core:subtasks] the task list counts the direct subtasks and the closed ones of each task, without counting archived or deleted ones', async () => {
    const parent = await create('Parent');
    const lone = await create('Lonely');
    const open = await create('Open one', { parentTaskId: parent.id });
    const closed = await create('Closed one', { parentTaskId: parent.id });
    const archived = await create('Archived one', { parentTaskId: parent.id });
    const deleted = await create('Deleted one', { parentTaskId: parent.id });
    await create('Child of the lone one', { parentTaskId: lone.id });
    await close(closed.id);
    await archiveTask(testDb.db, archived.id);
    await deleteTask(testDb.db, deleted.id);

    const page = await listTasks(testDb.db, fx.ctx, { listId: fx.listId });

    expect(page.items.map((item) => [item.title, item.subtasks])).toEqual([
      ['Parent', { total: 2, closed: 1 }],
      ['Lonely', { total: 1, closed: 0 }],
    ]);
    expect(lone.parentTaskId).toBeNull();
    expect(open.parentTaskId).toBe(parent.id);
  });

  it('[core:subtasks] a task without subtasks returns the empty list', async () => {
    const lone = await create('Lonely');

    expect(await listSubtasks(testDb.db, fx.ctx, lone.id)).toEqual({ items: [] });
  });

  it('[core:subtasks] an archived or deleted subtask does not show up, the ref reads the same as the id, and text that is neither is invalid_locator on task', async () => {
    const parent = await create('Parent');
    const kept = await create('Stays', { parentTaskId: parent.id });
    const archived = await create('Archived one', { parentTaskId: parent.id });
    const deleted = await create('Deleted one', { parentTaskId: parent.id });
    await archiveTask(testDb.db, archived.id);
    await deleteTask(testDb.db, deleted.id);

    expect((await listSubtasks(testDb.db, fx.ctx, parent.id)).items.map((item) => item.id)).toEqual([kept.id]);
    expect(await listSubtasks(testDb.db, fx.ctx, parent.ref)).toEqual(await listSubtasks(testDb.db, fx.ctx, parent.id));
    expect(await domainErrorOf(listSubtasks(testDb.db, fx.ctx, 'not-an-id'))).toEqual({
      kind: 'validation',
      issues: [{ path: ['task'], code: 'invalid_locator' }],
    });
  });

  it('[core:subtasks] a nonexistent, deleted or archived task is not_found', async () => {
    const parent = await create('Parent');
    const archived = await create('Archived one');
    const deleted = await create('Deleted one');
    await archiveTask(testDb.db, archived.id);
    await deleteTask(testDb.db, deleted.id);

    for (const taskId of [randomUUID(), archived.id, deleted.id]) {
      expect(await domainErrorOf(listSubtasks(testDb.db, fx.ctx, taskId)), taskId).toEqual({ kind: 'not_found', resource: 'task' });
    }
    expect((await listSubtasks(testDb.db, fx.ctx, parent.id)).items).toEqual([]);
  });
});
