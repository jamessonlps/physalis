import {
  activityOf,
  createCoreFixture,
  createTaskViaCore,
  idempotencyEntries,
  openTestDb,
  taskState,
  workspaceSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { searchTasks } from '../../brain/index.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';
import { updateTask } from './update-task.ts';

let testDb: TestDb;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  await testDb.pool.query(`
    CREATE TABLE test_failure_target (workspace_id uuid PRIMARY KEY, stage text NOT NULL);
    CREATE FUNCTION test_fail_after_update() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE target text;
    BEGIN
      SELECT stage INTO target FROM test_failure_target WHERE workspace_id = NEW.workspace_id;
      IF target IS NULL OR target <> TG_ARGV[0] THEN RETURN NEW; END IF;
      IF NOT EXISTS (SELECT 1 FROM items WHERE workspace_id = NEW.workspace_id AND revision > 1) THEN
        RAISE EXCEPTION 'failure before the task' USING ERRCODE = 'P0002';
      END IF;
      RAISE EXCEPTION 'failure induced after the task' USING ERRCODE = 'P0001';
    END;
    $$;
    CREATE TRIGGER test_fail_activity BEFORE INSERT ON activity
      FOR EACH ROW EXECUTE FUNCTION test_fail_after_update('activity');
    CREATE TRIGGER test_fail_idempotency BEFORE UPDATE ON idempotency_keys
      FOR EACH ROW EXECUTE FUNCTION test_fail_after_update('idempotency');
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

const NEW_TITLE = 'Confidential Planning of the budget';
const NEW_DESCRIPTION = 'Reserved content from the board';

describe('[core:update-rollback-complete] failure in the middle of update_task', () => {
  for (const stage of ['activity', 'idempotency'] as const) {
    it(`[core:update-rollback-complete] failure when writing ${stage} after the task: item, task, tsv, activity and idempotency as before`, async () => {
      const created = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Field trip', descriptionMd: 'Script' });
      const before = {
        task: await taskState(testDb.db, fx.workspaceId, created.id),
        counts: await workspaceSnapshot(testDb.db, fx.workspaceId),
        keys: await idempotencyEntries(testDb.db, fx.workspaceId),
        activity: await activityOf(testDb.db, fx.workspaceId, created.id),
      };
      await failAt(stage);
      const input = {
        taskId: created.id,
        expectedRevision: 1,
        changes: { title: NEW_TITLE, descriptionMd: NEW_DESCRIPTION, priority: 'urgent', dueDate: '2026-12-24' },
      } as const;

      const error = await rejectionOf(updateTask(testDb.db, fx.ctx, input, 'will-fail'));

      expect(error).toBeInstanceOf(PersistenceError);
      expect(error).toMatchObject({ code: 'P0001', message: 'database failure (SQLSTATE P0001)' });
      for (const content of ['budget', 'board', '2026-12-24']) {
        expect(JSON.stringify(error)).not.toContain(content);
        expect(String(error)).not.toContain(content);
      }
      expect(error).not.toHaveProperty('cause');
      expect({
        task: await taskState(testDb.db, fx.workspaceId, created.id),
        counts: await workspaceSnapshot(testDb.db, fx.workspaceId),
        keys: await idempotencyEntries(testDb.db, fx.workspaceId),
        activity: await activityOf(testDb.db, fx.workspaceId, created.id),
      }).toEqual(before);
      expect((await searchTasks(testDb.db, fx.ctx, { q: 'budget' })).items).toEqual([]);
      expect((await searchTasks(testDb.db, fx.ctx, { q: 'trip' })).items.map((item) => item.ref)).toEqual([created.ref]);

      await testDb.pool.query('DELETE FROM test_failure_target');
      expect(await updateTask(testDb.db, fx.ctx, input, 'will-fail')).toEqual({ id: created.id, ref: created.ref, revision: 2, spawnedRef: null });
      expect((await searchTasks(testDb.db, fx.ctx, { q: 'budget' })).items.map((item) => item.ref)).toEqual([created.ref]);
    });
  }
});
