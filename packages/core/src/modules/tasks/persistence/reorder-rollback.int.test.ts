import type { TaskOutput } from '@physalis/contracts';
import {
  activityOf,
  createCoreFixture,
  createTaskViaCore,
  idempotencyEntries,
  openTestDb,
  setTaskPosition,
  taskState,
  workspaceSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listTasks } from './list-tasks.ts';
import { reorderTask } from './reorder-task.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  await testDb.pool.query(`
    CREATE TABLE test_reorder_failure (workspace_id uuid PRIMARY KEY, stage text NOT NULL);
    CREATE FUNCTION test_fail_after_rebalance() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE target text;
    BEGIN
      SELECT stage INTO target FROM test_reorder_failure WHERE workspace_id = NEW.workspace_id;
      IF target IS NULL OR target <> TG_ARGV[0] THEN RETURN NEW; END IF;
      IF EXISTS (
        SELECT 1 FROM tasks WHERE workspace_id = NEW.workspace_id GROUP BY list_id, parent_task_id, position HAVING count(*) > 1
      ) THEN
        RAISE EXCEPTION 'failure before the rebalance' USING ERRCODE = 'P0002';
      END IF;
      RAISE EXCEPTION 'failure induced after the rebalance' USING ERRCODE = 'P0001';
    END;
    $$;
    CREATE TRIGGER test_reorder_fail_activity BEFORE INSERT ON activity
      FOR EACH ROW EXECUTE FUNCTION test_fail_after_rebalance('activity');
    CREATE TRIGGER test_reorder_fail_idempotency BEFORE UPDATE ON idempotency_keys
      FOR EACH ROW EXECUTE FUNCTION test_fail_after_rebalance('idempotency');
  `);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db);
});

afterEach(async () => {
  await testDb.pool.query('DELETE FROM test_reorder_failure');
});

async function failAt(stage: 'activity' | 'idempotency'): Promise<void> {
  await testDb.pool.query('INSERT INTO test_reorder_failure (workspace_id, stage) VALUES ($1, $2)', [fx.workspaceId, stage]);
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('should refuse');
}

async function order(): Promise<string[]> {
  return (await listTasks(testDb.db, fx.ctx, { listId: fx.listId })).items.map((item) => item.title);
}

describe('[core:reorder-rollback] failure in the middle of reorder_task', () => {
  for (const stage of ['activity', 'idempotency'] as const) {
    it(`[core:reorder-rollback] failure when writing ${stage} after the rebalancing: positions, revisions, activity and idempotency as before`, async () => {
      const created: TaskOutput[] = [];
      for (const title of ['A', 'B', 'C', 'D']) created.push(await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title }));
      const [a, b, c, d] = created;
      if (a === undefined || b === undefined || c === undefined || d === undefined) throw new Error('tasks missing');
      for (const task of [a, b, c]) await setTaskPosition(testDb.db, task.id, 'a0');
      const snapshot = async () => ({
        tasks: await Promise.all(created.map((task) => taskState(testDb.db, fx.workspaceId, task.id))),
        counts: await workspaceSnapshot(testDb.db, fx.workspaceId),
        keys: await idempotencyEntries(testDb.db, fx.workspaceId),
        activity: await Promise.all(created.map((task) => activityOf(testDb.db, fx.workspaceId, task.id))),
      });
      const before = await snapshot();
      const orderBefore = await order();
      await failAt(stage);
      const input = { taskId: d.id, expectedRevision: 1, beforeTaskId: a.id, afterTaskId: b.id };

      const error = await rejectionOf(reorderTask(testDb.db, fx.ctx, input, 'will-fail'));

      expect(error).toBeInstanceOf(PersistenceError);
      expect(error).toMatchObject({ code: 'P0001', message: 'database failure (SQLSTATE P0001)' });
      expect(error).not.toHaveProperty('cause');
      expect(await snapshot()).toEqual(before);
      expect(await order()).toEqual(orderBefore);

      await testDb.pool.query('DELETE FROM test_reorder_failure');
      expect(await reorderTask(testDb.db, fx.ctx, input, 'will-fail')).toEqual({ id: d.id, ref: d.ref, statusId: fx.statusIds.notStarted, revision: 2, spawnedRef: null });
      const final = await order();
      expect(final.slice(0, 2)).toEqual([orderBefore[0], 'D']);
      expect(new Set(final)).toEqual(new Set(['A', 'B', 'C', 'D']));
    });
  }
});
