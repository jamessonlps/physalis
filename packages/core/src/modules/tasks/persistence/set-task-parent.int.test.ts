import { WorkspaceId, type TaskOutput } from '@physalis/contracts';
import { tasks } from '@physalis/db';
import {
  activityOf,
  archiveTask,
  createCoreFixture,
  createList,
  createTaskViaCore,
  deleteTask,
  holdLock,
  idempotencyEntries,
  openTestDb,
  taskState,
  waitFor,
  waitingSessions,
  workspaceSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { asc, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { comparePositions } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
  await testDb.pool.query(`
    CREATE TABLE test_parent_failure (workspace_id uuid PRIMARY KEY);
    CREATE FUNCTION test_fail_parent() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.operation = 'set_task_parent' AND EXISTS (SELECT 1 FROM test_parent_failure WHERE workspace_id = NEW.workspace_id) THEN
        RAISE EXCEPTION 'failure induced in the middle of the reparent' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER test_fail_parent_activity BEFORE INSERT ON activity FOR EACH ROW EXECUTE FUNCTION test_fail_parent();
  `);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Reparent workspace');
});

afterEach(async () => {
  await testDb.pool.query('DELETE FROM test_parent_failure');
});

function create(title: string, extra: { listId?: string; parentTaskId?: string; ctx?: CoreFixture['ctx'] } = {}): Promise<TaskOutput> {
  const { ctx = fx.ctx, ...rest } = extra;
  return createTaskViaCore(testDb.db, { ...ctx, listId: rest.listId ?? fx.listId, title, ...(rest.parentTaskId === undefined ? {} : { parentTaskId: rest.parentTaskId }) });
}

function setParent(task: TaskOutput, parentTaskId: string | null, key: string = randomUUID(), expectedRevision = task.revision) {
  return core.setTaskParent(fx.ctx, { taskId: task.id, expectedRevision, parentTaskId }, key);
}

async function outcomeOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    return await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    if (error instanceof PersistenceError) return { sqlstate: error.code };
    throw error;
  }
}

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  const outcome = await outcomeOf(promise);
  if (typeof outcome === 'object' && outcome !== null && ('kind' in outcome || 'sqlstate' in outcome)) return outcome;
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

async function grandchildren(): Promise<number> {
  const result = await testDb.pool.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM tasks child JOIN tasks mother ON mother.item_id = child.parent_task_id
     WHERE child.workspace_id = $1 AND mother.parent_task_id IS NOT NULL`,
    [fx.workspaceId],
  );
  return result.rows[0]?.total ?? 0;
}

function holdStructure() {
  return holdLock(testDb.db, (tx) => lockWorkspaceStructure(tx, WorkspaceId.parse(fx.workspaceId)));
}

async function waitForAdvisory(total: number, description: string): Promise<void> {
  await waitFor(async () => (await waitingSessions(testDb.pool, 'advisory')) === total, { timeoutMs: 10_000, description });
}

describe('[core:reparent-task] making a subtask and promoting', () => {
  it('[core:reparent-task] becoming a subtask: end of the siblings, only the revision of the task goes up, activity with before and after; status and list do not change', async () => {
    const mother = await create('Parent');
    const sibling = await create('Sibling', { parentTaskId: mother.id });
    const task = await create('Task');
    const before = await taskState(testDb.db, fx.workspaceId, task.id);

    const { response, replayed } = await setParent(task, mother.id, 'become-subtask');

    expect(replayed).toBe(false);
    expect(response).toEqual({ id: task.id, ref: task.ref, parentTaskId: mother.id, revision: 2 });
    const after = await taskState(testDb.db, fx.workspaceId, task.id);
    expect(after).toMatchObject({ listId: before.listId, statusId: before.statusId, parentTaskId: mother.id, revision: 2 });
    expect(comparePositions(sibling.position, after.position)).toBe(-1);
    expect((await taskState(testDb.db, fx.workspaceId, mother.id)).revision).toBe(1);
    expect((await core.listSubtasks(fx.ctx, mother.id)).items.map((item) => item.title)).toEqual(['Sibling', 'Task']);
    expect((await activityOf(testDb.db, fx.workspaceId, task.id)).at(-1)).toMatchObject({
      operation: 'set_task_parent',
      actorId: fx.actorId,
      revision: 2,
      before: { parentTaskId: null, position: before.position },
      after: { parentTaskId: mother.id, position: after.position },
    });
  });

  it('[core:reparent-task] promoting it moves it to the end of the list; the ref on the task holds; idempotent by key', async () => {
    const mother = await create('Parent');
    const last = await create('Last');
    const child = await create('Child', { parentTaskId: mother.id });

    const first = await setParent(child, null, 'promote');
    const again = await setParent(child, null, 'promote');

    expect(first.response).toEqual({ id: child.id, ref: child.ref, parentTaskId: null, revision: 2 });
    expect(again).toEqual({ response: first.response, replayed: true });
    const after = await taskState(testDb.db, fx.workspaceId, child.id);
    expect(after.parentTaskId).toBeNull();
    expect(comparePositions(last.position, after.position)).toBe(-1);
    expect(await errorOf(setParent(child, mother.id, 'promote'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
  });

  it('[core:reparent-task] refusals with no writing: parent from another list, archived, deleted, from another workspace or nonexistent; archived task; mismatched revision; agent', async () => {
    const other = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Other', position: 'a1' });
    const foreignMother = await create('Parent from another list', { listId: other.list.id });
    const archivedMother = await create('Mother archived');
    await archiveTask(testDb.db, archivedMother.id);
    const deletedMother = await create('Deleted parent');
    await deleteTask(testDb.db, deletedMother.id);
    const stranger = await createCoreFixture(testDb.db, 'Another workspace for reparent');
    const strangerMother = await create('Foreign parent', { listId: stranger.listId, ctx: stranger.ctx });
    const task = await create('Task');
    const archivedTask = await create('Archived task');
    await archiveTask(testDb.db, archivedTask.id);
    const mother = await create('Parent');
    const snapshot = await everything();

    const errors = [
      await errorOf(setParent(task, foreignMother.id)),
      await errorOf(setParent(task, archivedMother.id)),
      await errorOf(setParent(task, deletedMother.id)),
      await errorOf(setParent(task, strangerMother.id)),
      await errorOf(setParent(task, randomUUID())),
      await errorOf(setParent(archivedTask, mother.id)),
      await errorOf(core.setTaskParent(fx.ctx, { taskId: strangerMother.id, expectedRevision: 1, parentTaskId: mother.id }, randomUUID())),
      await errorOf(setParent(task, mother.id, randomUUID(), 2)),
      await errorOf(core.setTaskParent({ ...fx.ctx, actorId: fx.agentActorId }, { taskId: task.id, expectedRevision: 1, parentTaskId: mother.id }, randomUUID())),
    ];

    expect(errors).toEqual([
      { kind: 'validation', issues: [{ path: ['parentTaskId'], code: 'parent_outside_list' }] },
      { kind: 'validation', issues: [{ path: ['parentTaskId'], code: 'parent_archived' }] },
      { kind: 'not_found', resource: 'task' },
      { kind: 'not_found', resource: 'task' },
      { kind: 'not_found', resource: 'task' },
      { kind: 'not_found', resource: 'task' },
      { kind: 'not_found', resource: 'task' },
      { kind: 'conflict', reason: 'revision' },
      { kind: 'forbidden' },
    ]);
    expect(await everything()).toEqual(snapshot);
  });

  it('[core:reparent-task] a failure in the middle undoes everything (position, revision, key); without the failure, the same key writes', async () => {
    const mother = await create('Parent');
    const task = await create('Task');
    const snapshot = await everything();
    await testDb.pool.query('INSERT INTO test_parent_failure (workspace_id) VALUES ($1)', [fx.workspaceId]);

    const error = await errorOf(setParent(task, mother.id, 'will-fail'));

    expect(error).toEqual({ sqlstate: 'P0001' });
    expect(await everything()).toEqual(snapshot);
    await testDb.pool.query('DELETE FROM test_parent_failure');
    expect((await setParent(task, mother.id, 'will-fail')).response.revision).toBe(2);
  });
});

describe('[core:reparent-no-cycle] one level, no cycle', () => {
  it('[core:reparent-no-cycle] the task itself as parent, a parent that is a subtask, a task with subtasks (archived included) and promoting one that is already a root are refused', async () => {
    const top = await create('Top');
    const sub = await create('Subtask', { parentTaskId: top.id });
    const withArchivedChild = await create('With archived child');
    const archivedChild = await create('Archived child', { parentTaskId: withArchivedChild.id });
    await archiveTask(testDb.db, archivedChild.id);
    const task = await create('Task');
    const snapshot = await everything();

    const errors = [
      await errorOf(setParent(task, task.id)),
      await errorOf(setParent(task, sub.id)),
      await errorOf(setParent(withArchivedChild, top.id)),
      await errorOf(setParent(task, null)),
    ];

    expect(errors).toEqual(
      ['parent_is_self', 'parent_is_subtask', 'task_has_subtasks', 'already_root'].map((code) => ({ kind: 'validation', issues: [{ path: ['parentTaskId'], code }] })),
    );
    expect(await everything()).toEqual(snapshot);
  });

  it('[core:reparent-no-cycle] A under B and B under A at the same time, in both forced orders: one wins, the other is refused, with no grandchild, no cycle and no deadlock', async () => {
    for (const order of ['a-first', 'b-first'] as const) {
      const a = await create(`A ${order}`);
      const b = await create(`B ${order}`);
      const held = await holdStructure();
      const first = order === 'a-first' ? outcomeOf(setParent(a, b.id)) : outcomeOf(setParent(b, a.id));
      await waitForAdvisory(1, 'the first write waits for the structural lock');
      const second = order === 'a-first' ? outcomeOf(setParent(b, a.id)) : outcomeOf(setParent(a, b.id));
      await waitForAdvisory(2, 'the second write to wait behind the first');
      await held.release();

      const [winner, loser] = await Promise.all([first, second]);

      expect(winner).toMatchObject({ replayed: false, response: { revision: 2 } });
      expect(loser).toEqual({ kind: 'validation', issues: [{ path: ['parentTaskId'], code: 'parent_is_subtask' }] });
      expect(await grandchildren()).toBe(0);
    }
  });

  it('[core:reparent-no-cycle] 10 rounds of crossed reparents with no forced order: one always wins, with no grandchild and no database failure', async () => {
    for (let round = 0; round < 10; round += 1) {
      const a = await create(`A ${String(round)}`);
      const b = await create(`B ${String(round)}`);

      const results = await Promise.all([outcomeOf(setParent(a, b.id)), outcomeOf(setParent(b, a.id))]);

      expect(results.filter((result) => typeof result === 'object' && result !== null && 'response' in result)).toHaveLength(1);
      expect(results.filter((result) => typeof result === 'object' && result !== null && 'sqlstate' in result)).toEqual([]);
    }
    expect(await grandchildren()).toBe(0);
  });
});

describe('[core:one-level-subtask] one-level subtask in create_task', () => {
  it('[core:one-level-subtask] creating a subtask under a subtask is parent_is_subtask, writing nothing', async () => {
    const top = await create('Top');
    const sub = await create('Subtask', { parentTaskId: top.id });
    const snapshot = await everything();

    const error = await errorOf(core.createTask(fx.ctx, { listId: fx.listId, title: 'Grandchild', parentTaskId: sub.id }, 'Grandchild'));

    expect(error).toEqual({ kind: 'validation', issues: [{ path: ['parentTaskId'], code: 'parent_is_subtask' }] });
    expect(await everything()).toEqual(snapshot);
  });

  it('[core:one-level-subtask] creating a child of M and putting M under P at the same time, in both orders: ends with one level only', async () => {
    for (const order of ['create-first', 'reparent-first'] as const) {
      const mother = await create(`M ${order}`);
      const top = await create(`P ${order}`);
      const createChild = () => outcomeOf(core.createTask(fx.ctx, { listId: fx.listId, title: `Child ${order}`, parentTaskId: mother.id }, randomUUID()));
      const reparent = () => outcomeOf(setParent(mother, top.id));
      const held = await holdStructure();
      const first = order === 'create-first' ? createChild() : reparent();
      await waitForAdvisory(1, 'the first write waits for the structural lock');
      const second = order === 'create-first' ? reparent() : createChild();
      await waitForAdvisory(2, 'the second write to wait behind the first');
      await held.release();

      const [created, moved] = order === 'create-first' ? await Promise.all([first, second]) : (await Promise.all([first, second])).reverse();

      if (order === 'create-first') {
        expect(created).toMatchObject({ replayed: false });
        expect(moved).toEqual({ kind: 'validation', issues: [{ path: ['parentTaskId'], code: 'task_has_subtasks' }] });
      } else {
        expect(moved).toMatchObject({ response: { parentTaskId: top.id } });
        expect(created).toEqual({ kind: 'validation', issues: [{ path: ['parentTaskId'], code: 'parent_is_subtask' }] });
      }
      expect(await grandchildren()).toBe(0);
    }
  });
});
