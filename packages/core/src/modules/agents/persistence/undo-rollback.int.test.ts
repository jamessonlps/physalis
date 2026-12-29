import type { TaskOutput } from '@physalis/contracts';
import {
  createCoreFixture,
  endSession,
  grantAgentSession,
  idempotencyEntries,
  openTestDb,
  taskState,
  undoActivity,
  workspaceSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  await testDb.pool.query(`
    CREATE TABLE test_undo_failure (workspace_id uuid PRIMARY KEY, stage text NOT NULL, item_id uuid);
    CREATE FUNCTION test_fail_undo_activity() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.operation = 'undo_session' AND EXISTS (
        SELECT 1 FROM test_undo_failure WHERE workspace_id = NEW.workspace_id AND stage = 'activity' AND item_id = NEW.item_id
      ) THEN
        RAISE EXCEPTION 'failure caused in the middle of the undo' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE FUNCTION test_fail_undo_idempotency() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.operation = 'undo_session' AND EXISTS (
        SELECT 1 FROM test_undo_failure WHERE workspace_id = NEW.workspace_id AND stage = 'idempotency'
      ) THEN
        RAISE EXCEPTION 'failure caused at the end of the undo' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER test_undo_fail_activity BEFORE INSERT ON activity
      FOR EACH ROW EXECUTE FUNCTION test_fail_undo_activity();
    CREATE TRIGGER test_undo_fail_idempotency BEFORE UPDATE ON idempotency_keys
      FOR EACH ROW EXECUTE FUNCTION test_fail_undo_idempotency();
  `);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for undo with failure');
});

afterEach(async () => {
  await testDb.pool.query('DELETE FROM test_undo_failure');
});

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('should refuse');
}

describe('[core:undo-rollback] failure in the middle of the application', () => {
  for (const stage of ['activity', 'idempotency'] as const) {
    it(`[core:undo-rollback] a failure while writing ${stage}: nothing archived, restored or written, and the same key undoes later`, async () => {
      const { response: existingRef } = await core.createTask(fx.ctx, { listId: fx.listId, title: 'Original' }, randomUUID());
      const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
      const imported: TaskOutput[] = [];
      for (const title of ['Imported 1', 'Imported 2']) {
        const { response } = await core.createTask(grant.ctx, { listId: fx.listId, title }, randomUUID());
        imported.push(await core.getTask(fx.ctx, response.id));
      }
      await core.updateTask(grant.ctx, { taskId: existingRef.id, expectedRevision: 1, changes: { title: 'Of the agent' } }, randomUUID());
      await endSession(core, fx.ctx, grant.sessionId);
      const ids = [...imported.map((task) => task.id), existingRef.id];
      const snapshot = async () => ({
        tasks: await Promise.all(ids.map((id) => taskState(testDb.db, fx.workspaceId, id))),
        counts: await workspaceSnapshot(testDb.db, fx.workspaceId),
        keys: await idempotencyEntries(testDb.db, fx.workspaceId),
      });
      const before = await snapshot();
      await testDb.pool.query('INSERT INTO test_undo_failure (workspace_id, stage, item_id) VALUES ($1, $2, $3)', [
        fx.workspaceId,
        stage,
        existingRef.id,
      ]);

      const error = await rejectionOf(core.undoAgentSession(fx.ctx, grant.sessionId, 'will-fail'));

      expect(error).toBeInstanceOf(PersistenceError);
      expect(error).toMatchObject({ code: 'P0001', message: 'database failure (SQLSTATE P0001)' });
      expect(await snapshot()).toEqual(before);
      expect(await undoActivity(testDb.db, fx.workspaceId)).toEqual([]);

      await testDb.pool.query('DELETE FROM test_undo_failure');
      const { response, replayed } = await core.undoAgentSession(fx.ctx, grant.sessionId, 'will-fail');
      expect(replayed).toBe(false);
      expect(response.items.map((item) => [item.itemId, item.effect])).toEqual([
        [imported[0]?.id, 'archive'],
        [imported[1]?.id, 'archive'],
        [existingRef.id, 'restore'],
      ]);
      expect(await undoActivity(testDb.db, fx.workspaceId)).toHaveLength(3);
    });
  }
});
