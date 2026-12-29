import { comments } from '@physalis/db';
import { createCoreFixture, createTaskViaCore, openTestDb, workspaceSnapshot, type CoreFixture, type TestDb } from '@physalis/testing';
import { and, count, eq } from 'drizzle-orm';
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
    CREATE FUNCTION test_fail_comment() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM test_failure_target WHERE workspace_id = NEW.workspace_id AND stage = TG_ARGV[0]) THEN
        RAISE EXCEPTION 'failure caused after writing the comment' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER test_fail_activity BEFORE INSERT ON activity FOR EACH ROW EXECUTE FUNCTION test_fail_comment('activity');
    CREATE TRIGGER test_fail_idempotency BEFORE UPDATE ON idempotency_keys FOR EACH ROW EXECUTE FUNCTION test_fail_comment('idempotency');
  `);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the rollback of comments');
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

const SECRET = 'Confidential Text of the comment';

async function commentCount(): Promise<number> {
  const [row] = await testDb.db.select({ total: count() }).from(comments).where(eq(comments.workspaceId, fx.workspaceId));
  return row?.total ?? 0;
}

describe('[core:comment-rollback] a failure after the comment is written', () => {
  for (const stage of ['activity', 'idempotency'] as const) {
    it(`[core:comment-rollback] a failure writing ${stage} undoes the comment, the activity and the key, without leaking the text, and the same key works afterwards`, async () => {
      const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Target' });
      const before = await workspaceSnapshot(testDb.db, fx.workspaceId);
      await testDb.pool.query('INSERT INTO test_failure_target (workspace_id, stage) VALUES ($1, $2)', [fx.workspaceId, stage]);

      const error = await rejectionOf(core.addComment(fx.ctx, target.id, { bodyMd: SECRET }, 'will-fail'));

      expect(error).toBeInstanceOf(PersistenceError);
      expect(error).toMatchObject({ code: 'P0001', message: 'database failure (SQLSTATE P0001)' });
      expect(JSON.stringify(error)).not.toContain('confidential');
      expect(String(error)).not.toContain('confidential');
      expect(error).not.toHaveProperty('cause');
      expect(await commentCount()).toBe(0);
      expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(before);

      await testDb.pool.query('DELETE FROM test_failure_target');
      const retried = await core.addComment(fx.ctx, target.id, { bodyMd: SECRET }, 'will-fail');
      expect(retried.replayed).toBe(false);
      expect(await commentCount()).toBe(1);
      expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toMatchObject({ activity: before.activity + 1, idempotencyKeys: before.idempotencyKeys + 1 });
    });
  }

  it('[core:comment-rollback] a failure writing the activity of an edit or a deletion undoes the new text and the deletion', async () => {
    const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Target' });
    const created = (await core.addComment(fx.ctx, target.id, { bodyMd: 'original' }, 'creates')).response;
    await testDb.pool.query('INSERT INTO test_failure_target (workspace_id, stage) VALUES ($1, $2)', [fx.workspaceId, 'activity']);
    const before = await workspaceSnapshot(testDb.db, fx.workspaceId);

    expect(await rejectionOf(core.editComment(fx.ctx, target.id, created.id, { bodyMd: SECRET }, 'editing'))).toBeInstanceOf(PersistenceError);
    expect(await rejectionOf(core.deleteComment(fx.ctx, target.id, created.id, 'delete'))).toBeInstanceOf(PersistenceError);

    const [row] = await testDb.db.select({ bodyMd: comments.bodyMd, editedAt: comments.editedAt, deletedAt: comments.deletedAt }).from(comments).where(and(eq(comments.workspaceId, fx.workspaceId), eq(comments.id, created.id)));
    expect(row).toEqual({ bodyMd: 'original', editedAt: null, deletedAt: null });
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
  });
});
