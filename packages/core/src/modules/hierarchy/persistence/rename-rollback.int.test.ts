import { createCoreFixture, openTestDb, structureSnapshot, type CoreFixture, type TestDb } from '@physalis/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  await testDb.pool.query(`
    CREATE TABLE test_failure_target (workspace_id uuid PRIMARY KEY, stage text NOT NULL);
    CREATE FUNCTION test_fail_rename() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM test_failure_target WHERE workspace_id = NEW.workspace_id AND stage = TG_ARGV[0]) THEN
        RAISE EXCEPTION 'failure caused after the name change' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER test_fail_activity BEFORE INSERT ON activity FOR EACH ROW EXECUTE FUNCTION test_fail_rename('activity');
    CREATE TRIGGER test_fail_idempotency BEFORE UPDATE ON idempotency_keys FOR EACH ROW EXECUTE FUNCTION test_fail_rename('idempotency');
  `);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the rollback of rename');
});

afterEach(async () => {
  await testDb.pool.query('DELETE FROM test_failure_target');
});

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('should refuse');
}

async function nameOf(table: 'spaces' | 'lists', id: string): Promise<string> {
  const result = await testDb.pool.query<{ name: string }>(`SELECT name FROM ${table} WHERE id = $1`, [id]);
  const row = result.rows[0];
  if (row === undefined) throw new Error('row not found');
  return row.name;
}

const NAME = 'Name confidential for renaming';

describe('[core:rename-structure] failure after the name change', () => {
  for (const stage of ['activity', 'idempotency'] as const) {
    it(`[core:rename-structure] failing to write ${stage} undoes everything (name, activity and idempotency), without leaking the name, and the same key works afterwards`, async () => {
      const before = await structureSnapshot(testDb.db, fx.workspaceId);
      const original = await nameOf('spaces', fx.spaceId);
      await testDb.pool.query('INSERT INTO test_failure_target (workspace_id, stage) VALUES ($1, $2)', [fx.workspaceId, stage]);

      const error = await rejectionOf(core.renameSpace(fx.ctx, fx.spaceId, { name: NAME }, 'will-fail'));

      expect(error).toBeInstanceOf(PersistenceError);
      expect(error).toMatchObject({ code: 'P0001', message: 'database failure (SQLSTATE P0001)' });
      expect(JSON.stringify(error)).not.toContain('confidential');
      expect(String(error)).not.toContain('confidential');
      expect(error).not.toHaveProperty('cause');
      expect(await nameOf('spaces', fx.spaceId)).toBe(original);
      expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual(before);

      await testDb.pool.query('DELETE FROM test_failure_target');
      const retried = await core.renameSpace(fx.ctx, fx.spaceId, { name: NAME }, 'will-fail');
      expect(retried.replayed).toBe(false);
      expect(await nameOf('spaces', fx.spaceId)).toBe(NAME);
      expect(await structureSnapshot(testDb.db, fx.workspaceId)).toMatchObject({ activity: before.activity + 1, idempotencyKeys: before.idempotencyKeys + 1 });
    });
  }

  it('[core:rename-structure] a failure in one workspace does not affect the renaming in the other', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    await testDb.pool.query('INSERT INTO test_failure_target (workspace_id, stage) VALUES ($1, $2)', [fx.workspaceId, 'activity']);

    const failing = await rejectionOf(core.renameList(fx.ctx, fx.listId, { name: NAME }, 'a'));
    const fine = await core.renameList(other.ctx, other.listId, { name: 'It works' }, 'a');

    expect(failing).toBeInstanceOf(PersistenceError);
    expect(fine.replayed).toBe(false);
    expect(await nameOf('lists', other.listId)).toBe('It works');
    expect(await nameOf('lists', fx.listId)).not.toBe(NAME);
  });
});
