import type { MoveTasksResponse, TaskOutput, UndoMoveTasksInput } from '@physalis/contracts';
import { tasks } from '@physalis/db';
import {
  activityOf,
  archiveTask,
  createCoreFixture,
  createList,
  createTaskViaCore,
  idempotencyEntries,
  openTestDb,
  taskState,
  workspaceSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { asc, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;
let destination: { id: string; active: string };

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Undo move workspace');
  const created = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Destination', position: 'a1' });
  destination = { id: created.list.id, active: created.active.id };
});

function create(title: string, extra: { listId?: string; parentTaskId?: string; statusId?: string } = {}): Promise<TaskOutput> {
  return createTaskViaCore(testDb.db, { ...fx.ctx, listId: extra.listId ?? fx.listId, title, ...extra });
}

async function moveAll(list: readonly TaskOutput[], key = randomUUID()): Promise<MoveTasksResponse> {
  const input = { tasks: list.map((task) => ({ taskId: task.id, expectedRevision: task.revision })), toListId: destination.id };
  return (await core.moveTasks(fx.ctx, input, key)).response;
}

function undoOf(response: MoveTasksResponse): UndoMoveTasksInput {
  return { moves: response.moved.map((task) => ({ taskId: task.id, revision: task.revision })) };
}

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error instanceof DomainFailure ? error.error : error;
  }
  throw new Error('should refuse');
}

async function everything() {
  const ids = await testDb.db.select({ id: tasks.itemId }).from(tasks).where(eq(tasks.workspaceId, fx.workspaceId)).orderBy(asc(tasks.itemId));
  return {
    tasks: await Promise.all(ids.map(({ id }) => taskState(testDb.db, fx.workspaceId, id))),
    counts: await workspaceSnapshot(testDb.db, fx.workspaceId),
    keys: await idempotencyEntries(testDb.db, fx.workspaceId),
  };
}

async function placeOf(task: TaskOutput) {
  const state = await taskState(testDb.db, fx.workspaceId, task.id);
  return { listId: state.listId, statusId: state.statusId, parentTaskId: state.parentTaskId, position: state.position };
}

describe('[core:move-undo] undo the move by revision', () => {
  it('[core:move-undo] the unit goes back to the list, status, parent and position from before (archived included), with revision + 1 and an activity from whoever undid it', async () => {
    const mother = await create('Parent');
    const child = await create('Child', { parentTaskId: mother.id, statusId: fx.statusIds.active });
    const archived = await create('Archived one', { parentTaskId: mother.id });
    await archiveTask(testDb.db, archived.id);
    const otherMother = await create('Another parent');
    const alone = await create('Lonely', { parentTaskId: otherMother.id });
    const places = await Promise.all([mother, child, archived, alone].map(placeOf));
    const moved = await moveAll([mother, alone]);

    const { response, replayed } = await core.undoMoveTasks(fx.ctx, undoOf(moved), 'undo');

    expect(replayed).toBe(false);
    expect(response.items.map((item) => [item.id, item.effect, item.reason]).sort()).toEqual(
      [
        [mother.id, 'restored', null],
        [child.id, 'restored', null],
        [alone.id, 'restored', null],
      ].sort(),
    );
    expect(await Promise.all([mother, child, archived, alone].map(placeOf))).toEqual(places);
    for (const task of [mother, child, archived, alone]) {
      const entries = await activityOf(testDb.db, fx.workspaceId, task.id);
      expect(entries.at(-1)).toMatchObject({ operation: 'undo_move_tasks', actorId: fx.actorId, revision: 3, after: await placeOf(task) });
      expect((await taskState(testDb.db, fx.workspaceId, task.id)).revision).toBe(3);
    }
    expect((await core.getTask(fx.ctx, alone.id)).updatedByActorId).toBe(fx.actorId);
    expect((await core.listSubtasks(fx.ctx, otherMother.id)).items.map((item) => item.id)).toEqual([alone.id]);
  });

  it('[core:move-undo] a task changed after the move stays, and its whole unit too', async () => {
    const mother = await create('Parent');
    const child = await create('Child', { parentTaskId: mother.id });
    const single = await create('Standalone');
    const moved = await moveAll([mother, single]);
    await core.updateTask(fx.ctx, { taskId: child.id, expectedRevision: 2, changes: { title: 'Edited child' } }, 'edit-child');
    const snapshot = await everything();

    const { response } = await core.undoMoveTasks(fx.ctx, undoOf(moved), 'undo-partial');

    const effects = new Map(response.items.map((item) => [item.id, item.effect]));
    expect(effects.get(mother.id)).toBe('kept');
    expect(effects.get(child.id)).toBe('kept');
    expect(effects.get(single.id)).toBe('restored');
    expect(response.items.find((item) => item.id === mother.id)?.reason).toBe('changed_after_move');
    const after = await everything();
    expect(after.tasks.filter((_, index) => snapshot.tasks[index]?.title !== 'Standalone')).toEqual(snapshot.tasks.filter((state) => state.title !== 'Standalone'));
  });

  it('[core:move-undo] a new child created after the move holds the unit', async () => {
    const mother = await create('Parent');
    const moved = await moveAll([mother]);
    await create('new Child', { listId: destination.id, parentTaskId: mother.id });

    const { response } = await core.undoMoveTasks(fx.ctx, undoOf(moved), 'undo-with-new-child');

    expect(response.items).toEqual([{ id: mother.id, ref: mother.ref, effect: 'kept', reason: 'changed_after_move' }]);
    expect((await taskState(testDb.db, fx.workspaceId, mother.id)).listId).toBe(destination.id);
  });

  it('[core:move-undo] a subtask moved on its own stays when its parent from before was archived or became a subtask', async () => {
    const formerMother = await create('Parent from before');
    const alone = await create('Lonely', { parentTaskId: formerMother.id });
    const moved = await moveAll([alone]);
    await archiveTask(testDb.db, formerMother.id);

    expect((await core.undoMoveTasks(fx.ctx, undoOf(moved), 'parent-archived')).response.items[0]?.effect).toBe('kept');

    const secondMother = await create('Second parent');
    const second = await create('Second alone', { parentTaskId: secondMother.id });
    const top = await create('Top');
    const movedSecond = await moveAll([second]);
    await core.setTaskParent(fx.ctx, { taskId: secondMother.id, expectedRevision: 1, parentTaskId: top.id }, 'parent-becomes-subtask');

    expect((await core.undoMoveTasks(fx.ctx, undoOf(movedSecond), 'parent-subtask')).response.items[0]?.effect).toBe('kept');
    expect((await taskState(testDb.db, fx.workspaceId, second.id)).listId).toBe(destination.id);
  });

  it('[core:move-undo] idempotent: the same key returns the stored response; another key after it was undone leaves everything as it is', async () => {
    const task = await create('Task');
    const moved = await moveAll([task]);
    const first = await core.undoMoveTasks(fx.ctx, undoOf(moved), 'undo-once');
    const snapshot = await everything();

    expect(await core.undoMoveTasks(fx.ctx, undoOf(moved), 'undo-once')).toEqual({ response: first.response, replayed: true });
    expect(await everything()).toEqual(snapshot);

    const second = await core.undoMoveTasks(fx.ctx, undoOf(moved), 'undo-new-again');
    expect(second.response.items).toEqual([{ id: task.id, ref: task.ref, effect: 'kept', reason: 'changed_after_move' }]);
    const undone = await core.undoMoveTasks(fx.ctx, { moves: [{ taskId: task.id, revision: 3 }] }, 'undo-the-undo');
    expect(undone.response.items[0]?.effect).toBe('kept');
    expect((await taskState(testDb.db, fx.workspaceId, task.id)).listId).toBe(fx.listId);
  });

  it('[core:move-undo] a revision that is not from a move stays; a nonexistent task is not_found; an agent is forbidden; nothing is written on the refusals', async () => {
    const task = await create('Task');

    const notMoved = await core.undoMoveTasks(fx.ctx, { moves: [{ taskId: task.id, revision: 1 }] }, 'not-moved');
    expect(notMoved.response.items).toEqual([{ id: task.id, ref: task.ref, effect: 'kept', reason: 'changed_after_move' }]);

    const snapshot = await everything();
    expect(await errorOf(core.undoMoveTasks(fx.ctx, { moves: [{ taskId: randomUUID(), revision: 2 }] }, 'nonexistent'))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await errorOf(core.undoMoveTasks({ ...fx.ctx, actorId: fx.agentActorId }, { moves: [{ taskId: task.id, revision: 2 }] }, 'agent'))).toEqual({ kind: 'forbidden' });
    expect(await everything()).toEqual(snapshot);
  });
});
