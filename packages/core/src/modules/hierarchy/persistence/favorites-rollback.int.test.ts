import { favorites } from '@physalis/db';
import { createCoreFixture, createTaskViaCore, openTestDb, workspaceSnapshot, type CoreFixture, type TestDb } from '@physalis/testing';
import { eq } from 'drizzle-orm';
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
    CREATE TABLE test_failure_target (workspace_id uuid PRIMARY KEY);
    CREATE FUNCTION test_fail_favorite() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM test_failure_target WHERE workspace_id = NEW.workspace_id) THEN
        RAISE EXCEPTION 'failure caused after writing the favorite' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER test_fail_idempotency BEFORE UPDATE ON idempotency_keys FOR EACH ROW EXECUTE FUNCTION test_fail_favorite();
  `);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the favorites rollback');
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

const favoriteCount = async () => (await testDb.db.select({ id: favorites.id }).from(favorites).where(eq(favorites.workspaceId, fx.workspaceId))).length;

describe('[core:favorite-rollback] failure after the favorite is written', () => {
  it('[core:favorite-rollback] a failure storing the response undoes the favorite and the key, and the same key works afterwards', async () => {
    const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Target' });
    const before = await workspaceSnapshot(testDb.db, fx.workspaceId);
    await testDb.pool.query('INSERT INTO test_failure_target (workspace_id) VALUES ($1)', [fx.workspaceId]);

    const error = await rejectionOf(core.setFavorite(fx.ctx, { kind: 'task', id: target.id }, 'will-fail'));

    expect(error).toBeInstanceOf(PersistenceError);
    expect(error).toMatchObject({ code: 'P0001', message: 'database failure (SQLSTATE P0001)' });
    expect(error).not.toHaveProperty('cause');
    expect(await favoriteCount()).toBe(0);
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(before);

    await testDb.pool.query('DELETE FROM test_failure_target');
    const retried = await core.setFavorite(fx.ctx, { kind: 'task', id: target.id }, 'will-fail');
    expect(retried.replayed).toBe(false);
    expect(await favoriteCount()).toBe(1);
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toMatchObject({ idempotencyKeys: before.idempotencyKeys + 1 });
  });

  it('[core:favorite-rollback] a failure storing the unfavorite response keeps the favorite', async () => {
    const list = fx.listId;
    await core.setFavorite(fx.ctx, { kind: 'list', id: list }, 'favorite');
    const before = await workspaceSnapshot(testDb.db, fx.workspaceId);
    await testDb.pool.query('INSERT INTO test_failure_target (workspace_id) VALUES ($1)', [fx.workspaceId]);

    expect(await rejectionOf(core.unsetFavorite(fx.ctx, { kind: 'list', id: list }, 'unfavorite'))).toBeInstanceOf(PersistenceError);

    expect(await favoriteCount()).toBe(1);
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
  });
});
