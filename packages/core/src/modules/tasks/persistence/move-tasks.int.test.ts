import type { MoveTasksInput, TaskOutput } from '@physalis/contracts';
import { activity, statuses, tasks } from '@physalis/db';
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
  openTestDb,
  setTaskPosition,
  taskState,
  workspaceSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { comparePositions } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;
let destination: { id: string; notStarted: string; active: string; review: string; closed: string };

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  await testDb.pool.query(`
    CREATE TABLE test_move_failure (workspace_id uuid PRIMARY KEY);
    CREATE FUNCTION test_fail_move() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.operation = 'move_tasks' AND EXISTS (SELECT 1 FROM test_move_failure WHERE workspace_id = NEW.workspace_id) THEN
        RAISE EXCEPTION 'failure induced in the middle of the move' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER test_fail_move_activity BEFORE INSERT ON activity FOR EACH ROW EXECUTE FUNCTION test_fail_move();
  `);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Move workspace');
  const created = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Destination', position: 'a1' });
  const review = await addStatus(testDb.db, { workspaceId: fx.workspaceId, listId: created.list.id, group: 'active', position: 'a0', name: 'Review' });
  destination = { id: created.list.id, notStarted: created.notStarted.id, active: created.active.id, review: review.id, closed: created.closed.id };
});

afterEach(async () => {
  await testDb.pool.query('DELETE FROM test_move_failure');
});

function create(title: string, extra: { listId?: string; parentTaskId?: string; statusId?: string; ctx?: CoreFixture['ctx'] } = {}): Promise<TaskOutput> {
  return createTaskViaCore(testDb.db, {
    ...(extra.ctx ?? fx.ctx),
    listId: extra.listId ?? fx.listId,
    title,
    ...(extra.parentTaskId === undefined ? {} : { parentTaskId: extra.parentTaskId }),
    ...(extra.statusId === undefined ? {} : { statusId: extra.statusId }),
  });
}

function move(list: readonly TaskOutput[], toListId: string, statusMap?: MoveTasksInput['statusMap']): MoveTasksInput {
  return { tasks: list.map((task) => ({ taskId: task.id, expectedRevision: task.revision })), toListId, ...(statusMap === undefined ? {} : { statusMap }) };
}

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error instanceof DomainFailure ? error.error : error;
  }
  throw new Error('should refuse');
}

async function everything(workspaceId = fx.workspaceId) {
  const ids = await testDb.db.select({ id: tasks.itemId }).from(tasks).where(eq(tasks.workspaceId, workspaceId)).orderBy(asc(tasks.itemId));
  return {
    tasks: await Promise.all(ids.map(({ id }) => taskState(testDb.db, workspaceId, id))),
    counts: await workspaceSnapshot(testDb.db, workspaceId),
    keys: await idempotencyEntries(testDb.db, workspaceId),
  };
}

async function titlesIn(listId: string): Promise<string[]> {
  const page = await core.listTasks(fx.ctx, { listId, filters: { showClosed: true }, limit: 100 });
  return page.items.map((item) => item.title);
}

describe('[core:move-tree] move the task together with its subtasks', () => {
  it('[core:move-tree] parent and children (archived and deleted ones included) change list together: same ref, end of the list, revision + 1 and activity', async () => {
    const already = await create('Already in the destination', { listId: destination.id });
    const mother = await create('Parent');
    const visible = await create('Visible child', { parentTaskId: mother.id, statusId: fx.statusIds.active });
    const archived = await create('Archived child', { parentTaskId: mother.id, statusId: fx.statusIds.closed });
    const deleted = await create('Child deleted', { parentTaskId: mother.id });
    await archiveTask(testDb.db, archived.id);
    await deleteTask(testDb.db, deleted.id);
    const before = await Promise.all([visible, archived, deleted].map((task) => taskState(testDb.db, fx.workspaceId, task.id)));

    const { response, replayed } = await core.moveTasks(fx.ctx, move([mother], destination.id), 'move-tree');

    expect(replayed).toBe(false);
    expect(response).toEqual({
      toListId: destination.id,
      moved: [
        { id: mother.id, ref: mother.ref, statusId: destination.notStarted, parentTaskId: null, revision: 2 },
        { id: visible.id, ref: visible.ref, statusId: destination.active, parentTaskId: mother.id, revision: 2 },
      ],
    });
    const motherAfter = await taskState(testDb.db, fx.workspaceId, mother.id);
    expect(motherAfter).toMatchObject({ listId: destination.id, parentTaskId: null, statusId: destination.notStarted, revision: 2 });
    expect(comparePositions(already.position, motherAfter.position)).toBe(-1);
    const [visibleAfter, archivedAfter, deletedAfter] = await Promise.all([visible, archived, deleted].map((task) => taskState(testDb.db, fx.workspaceId, task.id)));
    expect(visibleAfter).toMatchObject({ listId: destination.id, parentTaskId: mother.id, statusId: destination.active, revision: 2, position: before[0]?.position });
    expect(archivedAfter).toMatchObject({ listId: destination.id, parentTaskId: mother.id, statusId: destination.closed, revision: 2, position: before[1]?.position });
    expect(deletedAfter).toMatchObject({ listId: destination.id, parentTaskId: mother.id, statusId: destination.notStarted, revision: 2 });
    expect((await core.getTask(fx.ctx, mother.ref)).ref).toBe(mother.ref);

    const [, moveEntry] = await activityOf(testDb.db, fx.workspaceId, mother.id);
    expect(moveEntry).toMatchObject({
      actorId: fx.actorId,
      operation: 'move_tasks',
      revision: 2,
      before: { listId: fx.listId, statusId: fx.statusIds.notStarted, parentTaskId: null, position: mother.position },
      after: { listId: destination.id, statusId: destination.notStarted, parentTaskId: null, position: motherAfter.position, rootTaskId: mother.id },
    });
    for (const child of [visible, archived, deleted]) {
      const entries = await activityOf(testDb.db, fx.workspaceId, child.id);
      expect(entries.at(-1)).toMatchObject({ operation: 'move_tasks', revision: 2, after: { listId: destination.id, parentTaskId: mother.id, rootTaskId: mother.id } });
    }
  });

  it('[core:move-tree] the reads and the hierarchy reflect the move, and whoever changed it last is whoever moved it', async () => {
    const mother = await create('Parent');
    const child = await create('Child', { parentTaskId: mother.id });

    await core.moveTasks(fx.ctx, move([mother], destination.id), 'move-readings');

    expect(await titlesIn(fx.listId)).toEqual([]);
    expect(await titlesIn(destination.id)).toEqual(['Parent']);
    expect((await core.listSubtasks(fx.ctx, mother.id)).items.map((item) => [item.title, item.listId])).toEqual([['Child', destination.id]]);
    const read = await core.getTask(fx.ctx, child.id);
    expect(read).toMatchObject({ listId: destination.id, parentTaskId: mother.id, updatedByActorId: fx.actorId, revision: 2 });
    const lists = (await core.getHierarchy(fx.ctx)).spaces.flatMap((space) => space.lists);
    expect(lists.map((list) => [list.id, list.openCount])).toEqual([
      [fx.listId, 0],
      [destination.id, 1],
    ]);
  });

  it('[core:move-tree] a subtask requested on its own becomes a top-level task of the destination; the parent stays in the source; requested with its parent, it goes along with it', async () => {
    const mother = await create('Parent');
    const alone = await create('Lonely', { parentTaskId: mother.id });
    const other = await create('Another parent');
    const along = await create('Together', { parentTaskId: other.id });

    const { response } = await core.moveTasks(fx.ctx, move([alone, other, along], destination.id), 'move-alone');

    expect(response.moved.map((item) => [item.id, item.parentTaskId])).toEqual([
      [alone.id, null],
      [other.id, null],
      [along.id, other.id],
    ]);
    expect(await taskState(testDb.db, fx.workspaceId, alone.id)).toMatchObject({ listId: destination.id, parentTaskId: null });
    expect(await taskState(testDb.db, fx.workspaceId, mother.id)).toMatchObject({ listId: fx.listId, revision: 1 });
    expect((await core.listSubtasks(fx.ctx, mother.id)).items).toEqual([]);
    expect(await taskState(testDb.db, fx.workspaceId, along.id)).toMatchObject({ listId: destination.id, parentTaskId: other.id });
  });

  it('[core:move-tree] the roots go to the end in the (position, id) order they had before; with an invalid last key in the destination, it is rebalanced', async () => {
    const first = await create('First');
    const second = await create('Second');
    const third = await create('Third');
    await setTaskPosition(testDb.db, third.id, 'a0');
    await setTaskPosition(testDb.db, first.id, 'a5');
    const blocker = await create('Invalid key', { listId: destination.id });
    await setTaskPosition(testDb.db, blocker.id, 'invalid key');

    const { response } = await core.moveTasks(fx.ctx, move([first, second, third], destination.id), 'move-order');

    expect(response.moved.map((item) => item.id)).toEqual([third.id, second.id, first.id]);
    expect(await titlesIn(destination.id)).toEqual(['Invalid key', 'Third', 'Second', 'First']);
    expect((await taskState(testDb.db, fx.workspaceId, blocker.id)).revision).toBe(1);
  });
});

describe('[core:move-status-by-group] status in the destination', () => {
  it('[core:move-status-by-group] without a statusMap, the group default in the destination applies, even with another status before it in the group', async () => {
    const doing = await create('In progress', { statusId: fx.statusIds.active });
    const done = await create('Done', { statusId: fx.statusIds.closed });

    const { response } = await core.moveTasks(fx.ctx, move([doing, done], destination.id), 'move-default');

    expect(response.moved.map((item) => item.statusId)).toEqual([destination.active, destination.closed]);
  });

  it('[core:move-status-by-group] with a statusMap, the explicit destination applies, even from another group', async () => {
    const doing = await create('In progress', { statusId: fx.statusIds.active });
    const todo = await create('To do');

    const statusMap = [
      { fromStatusId: fx.statusIds.active, toStatusId: destination.review },
      { fromStatusId: fx.statusIds.notStarted, toStatusId: destination.closed },
    ];
    const { response } = await core.moveTasks(fx.ctx, move([doing, todo], destination.id, statusMap), 'move-map');

    expect(response.moved.map((item) => [item.id, item.statusId])).toEqual([
      [doing.id, destination.review],
      [todo.id, destination.closed],
    ]);
  });

  it('[core:move-status-by-group] a group with no default in the destination, a status with no map entry, or a destination from another list are refused without writing anything', async () => {
    const doing = await create('In progress', { statusId: fx.statusIds.active });
    await create('Child', { parentTaskId: doing.id });
    await testDb.db
      .update(statuses)
      .set({ isDefault: false })
      .where(and(eq(statuses.listId, destination.id), eq(statuses.group, 'active')));
    const snapshot = await everything();

    const noDefault = await errorOf(core.moveTasks(fx.ctx, move([doing], destination.id), 'no-default'));
    const unmapped = await errorOf(
      core.moveTasks(fx.ctx, move([doing], destination.id, [{ fromStatusId: fx.statusIds.active, toStatusId: destination.active }]), 'no-input'),
    );
    const outside = await errorOf(
      core.moveTasks(
        fx.ctx,
        move([doing], destination.id, [
          { fromStatusId: fx.statusIds.active, toStatusId: fx.statusIds.active },
          { fromStatusId: fx.statusIds.notStarted, toStatusId: destination.notStarted },
        ]),
        'outside-the-list',
      ),
    );

    expect(noDefault).toEqual({ kind: 'validation', issues: [{ path: ['statusMap'], code: 'status_mapping' }] });
    expect(unmapped).toEqual({ kind: 'validation', issues: [{ path: ['statusMap'], code: 'status_mapping' }] });
    expect(outside).toEqual({ kind: 'validation', issues: [{ path: ['statusMap', 0, 'toStatusId'], code: 'status_outside_list' }] });
    expect(await everything()).toEqual(snapshot);
  });
});

describe('[core:move-refusals] move refusals, writing nothing', () => {
  it('[core:move-refusals] a task already in the destination is same_list (the whole request)', async () => {
    const here = await create('Here');
    const there = await create('Over there', { listId: destination.id });
    const snapshot = await everything();

    expect(await errorOf(core.moveTasks(fx.ctx, move([here, there], destination.id), 'same-list'))).toEqual({
      kind: 'validation',
      issues: [{ path: ['toListId'], code: 'same_list' }],
    });
    expect(await everything()).toEqual(snapshot);
  });

  it('[core:move-refusals] a nonexistent destination or one from another workspace is not_found list; a nonexistent, archived, deleted or other-workspace task is not_found task', async () => {
    const task = await create('Task');
    const archived = await create('Archived one');
    await archiveTask(testDb.db, archived.id);
    const deleted = await create('Deleted one');
    await deleteTask(testDb.db, deleted.id);
    const stranger = await createCoreFixture(testDb.db, 'Another workspace');
    const strangerTask = await create('Unrelated', { listId: stranger.listId, ctx: stranger.ctx });
    const snapshot = await everything();
    const strangerSnapshot = await everything(stranger.workspaceId);

    const attempts = [
      () => core.moveTasks(fx.ctx, move([task], randomUUID()), 'r1'),
      () => core.moveTasks(fx.ctx, move([task], stranger.listId), 'r2'),
      () => core.moveTasks(fx.ctx, { tasks: [{ taskId: randomUUID(), expectedRevision: 1 }], toListId: destination.id }, 'r3'),
      () => core.moveTasks(fx.ctx, move([task, archived], destination.id), 'r4'),
      () => core.moveTasks(fx.ctx, move([deleted], destination.id), 'r5'),
      () => core.moveTasks(fx.ctx, move([strangerTask], destination.id), 'r6'),
    ];
    const errors = [];
    for (const attempt of attempts) errors.push(await errorOf(attempt()));

    expect(errors).toEqual([
      { kind: 'not_found', resource: 'list' },
      { kind: 'not_found', resource: 'list' },
      { kind: 'not_found', resource: 'task' },
      { kind: 'not_found', resource: 'task' },
      { kind: 'not_found', resource: 'task' },
      { kind: 'not_found', resource: 'task' },
    ]);
    expect(await everything()).toEqual(snapshot);
    expect(await everything(stranger.workspaceId)).toEqual(strangerSnapshot);
  });

  it('[core:move-refusals] a mismatched revision is conflict revision: nothing changes, neither in the task nor in its children', async () => {
    const mother = await create('Parent');
    await create('Child', { parentTaskId: mother.id });
    const other = await create('Other');
    await core.updateTask(fx.ctx, { taskId: mother.id, expectedRevision: 1, changes: { title: 'Parent edited' } }, 'edit');
    const snapshot = await everything();

    expect(await errorOf(core.moveTasks(fx.ctx, move([other, mother], destination.id), 'review-old'))).toEqual({ kind: 'conflict', reason: 'revision' });
    expect(await everything()).toEqual(snapshot);
  });

  it('[core:move-refusals] the agent is forbidden before reserving the key', async () => {
    const task = await create('Task');
    const snapshot = await everything();

    expect(await errorOf(core.moveTasks({ ...fx.ctx, actorId: fx.agentActorId }, move([task], destination.id), 'agent'))).toEqual({ kind: 'forbidden' });
    expect(await everything()).toEqual(snapshot);
  });
});

describe('[core:idempotent-move] idempotency and the transaction of the move', () => {
  it('[core:idempotent-move] a repeat returns the stored response without moving again; the same key with another request is conflict idempotency', async () => {
    const task = await create('Task');
    const other = await create('Other');
    const first = await core.moveTasks(fx.ctx, move([task], destination.id), 'move-once');
    const snapshot = await everything();

    const again = await core.moveTasks(fx.ctx, move([task, task], destination.id), 'move-once');

    expect(again).toEqual({ response: first.response, replayed: true });
    expect(await everything()).toEqual(snapshot);
    expect(await errorOf(core.moveTasks(fx.ctx, move([other], destination.id), 'move-once'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect(await everything()).toEqual(snapshot);
  });

  it('[core:idempotent-move] a failure in the middle (after the rows changed) undoes everything; without the failure, the same key moves', async () => {
    const mother = await create('Parent');
    await create('Child', { parentTaskId: mother.id });
    const blocker = await create('Invalid key', { listId: destination.id });
    await setTaskPosition(testDb.db, blocker.id, 'invalid key');
    const snapshot = await everything();
    await testDb.pool.query('INSERT INTO test_move_failure (workspace_id) VALUES ($1)', [fx.workspaceId]);

    const error = await errorOf(core.moveTasks(fx.ctx, move([mother], destination.id), 'will-fail'));

    expect(error).toBeInstanceOf(PersistenceError);
    expect(error).toMatchObject({ code: 'P0001' });
    expect(await everything()).toEqual(snapshot);

    await testDb.pool.query('DELETE FROM test_move_failure');
    expect((await core.moveTasks(fx.ctx, move([mother], destination.id), 'will-fail')).response.moved).toHaveLength(2);
  });
});

describe('[core:hierarchy-with-default] default of each group in the hierarchy', () => {
  it('[core:hierarchy-with-default] each status carries isDefault: one default per group in new lists; the extra status is not the default', async () => {
    const lists = (await core.getHierarchy(fx.ctx)).spaces.flatMap((space) => space.lists);
    const target = lists.find((list) => list.id === destination.id);

    expect(target?.statuses.map((item) => [item.id, item.group, item.isDefault])).toEqual([
      [destination.notStarted, 'not_started', true],
      [destination.review, 'active', false],
      [destination.active, 'active', true],
      [destination.closed, 'closed', true],
    ]);
    for (const list of lists) {
      for (const group of ['not_started', 'active', 'closed']) {
        expect(list.statuses.filter((item) => item.group === group && item.isDefault)).toHaveLength(1);
      }
    }
  });
});

describe('[core:plan-actor-and-session] the move applied by an approved plan', () => {
  it('[core:plan-actor-and-session] the move activities carry the approving person as actor and the session of the plan; a move made by the person itself stays without a session', async () => {
    const now = new Date();
    const parent = await create('Parent', { statusId: fx.statusIds.active });
    const child = await create('Child', { parentTaskId: parent.id });
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now });
    const { response: plan } = await core.proposePlan(grant.ctx, { kind: 'move', title: 'Move', taskIds: [parent.id], toListId: destination.id }, randomUUID(), now);

    const { response } = await core.approvePlan(fx.ctx, plan.id, randomUUID(), now);

    expect(response.plan.state).toBe('applied');
    const moved = await testDb.db
      .select({ itemId: activity.itemId, actorId: activity.actorId, sessionId: activity.sessionId })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'move_tasks')));
    expect(moved.map((row) => ({ actorId: row.actorId, sessionId: row.sessionId }))).toEqual([
      { actorId: fx.actorId, sessionId: grant.sessionId },
      { actorId: fx.actorId, sessionId: grant.sessionId },
    ]);
    expect(new Set(moved.map((row) => row.itemId))).toEqual(new Set([parent.id, child.id]));

    const loose = await create('Loose');
    await core.moveTasks(fx.ctx, { tasks: [{ taskId: loose.id, expectedRevision: 1 }], toListId: destination.id }, randomUUID());
    expect((await activityOf(testDb.db, fx.workspaceId, loose.id)).at(-1)).toMatchObject({ operation: 'move_tasks', actorId: fx.actorId });
    const [personal] = await testDb.db
      .select({ sessionId: activity.sessionId })
      .from(activity)
      .where(and(eq(activity.itemId, loose.id), eq(activity.operation, 'move_tasks')));
    expect(personal?.sessionId).toBeNull();
  });
});
