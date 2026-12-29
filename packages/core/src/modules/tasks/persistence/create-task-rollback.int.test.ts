import { createCoreFixture, openTestDb, workspaceSnapshot, type CoreFixture, type TestDb } from '@physalis/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTask } from './create-task.ts';
import { searchTasks } from '../../brain/index.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  await testDb.pool.query(`
    CREATE TABLE test_failure_target (workspace_id uuid PRIMARY KEY, stage text NOT NULL);
    CREATE FUNCTION test_fail_after_task() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE target text;
    BEGIN
      SELECT stage INTO target FROM test_failure_target WHERE workspace_id = NEW.workspace_id;
      IF target IS NULL OR target <> TG_ARGV[0] THEN RETURN NEW; END IF;
      IF NOT EXISTS (SELECT 1 FROM tasks WHERE workspace_id = NEW.workspace_id) THEN
        RAISE EXCEPTION 'failure before the task' USING ERRCODE = 'P0002';
      END IF;
      RAISE EXCEPTION 'failure caused after the task' USING ERRCODE = 'P0001';
    END;
    $$;
    CREATE TRIGGER test_fail_activity BEFORE INSERT ON activity
      FOR EACH ROW EXECUTE FUNCTION test_fail_after_task('activity');
    CREATE TRIGGER test_fail_idempotency BEFORE UPDATE ON idempotency_keys
      FOR EACH ROW EXECUTE FUNCTION test_fail_after_task('idempotency');
  `);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db);
});

afterEach(async () => {
  await testDb.pool.query('DELETE FROM test_failure_target');
});

async function failAt(stage: 'activity' | 'idempotency'): Promise<void> {
  await testDb.pool.query('INSERT INTO test_failure_target (workspace_id, stage) VALUES ($1, $2)', [fx.workspaceId, stage]);
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('should refuse');
}

const TITLE = 'Confidential Planning of the budget';

describe('[core:rollback-complete] failure in the middle of create_task', () => {
  for (const stage of ['activity', 'idempotency'] as const) {
    it(`[core:rollback-complete] failure when writing ${stage} after the task: no item, task, activity, idempotency or search, and the counter as before`, async () => {
      await createTask(testDb.db, fx.ctx, { listId: fx.listId, title: 'Previous Task' }, 'before');
      const before = await workspaceSnapshot(testDb.db, fx.workspaceId);
      await failAt(stage);

      const error = await rejectionOf(
        createTask(testDb.db, fx.ctx, { listId: fx.listId, title: TITLE, descriptionMd: 'content of the user' }, 'will-fail'),
      );

      expect(error).toBeInstanceOf(PersistenceError);
      expect(error).toMatchObject({ code: 'P0001', message: 'database failure (SQLSTATE P0001)' });
      expect(JSON.stringify(error)).not.toContain('budget');
      expect(String(error)).not.toContain('budget');
      expect(error).not.toHaveProperty('cause');
      expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
      expect((await searchTasks(testDb.db, fx.ctx, { q: 'budget' })).items).toEqual([]);

      await testDb.pool.query('DELETE FROM test_failure_target');
      const created = await createTask(testDb.db, fx.ctx, { listId: fx.listId, title: TITLE }, 'will-fail');
      expect(created.ref).toBe('TASK-2');
      expect((await searchTasks(testDb.db, fx.ctx, { q: 'budget' })).items.map((item) => item.ref)).toEqual(['TASK-2']);
    });
  }
});
