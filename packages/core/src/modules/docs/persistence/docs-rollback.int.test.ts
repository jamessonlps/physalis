import { createCoreFixture, idempotencyEntries, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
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
    CREATE FUNCTION test_fail_doc_write() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM test_failure_target WHERE workspace_id = NEW.workspace_id AND stage = TG_ARGV[0]) THEN
        RAISE EXCEPTION 'failure provoked after the doc insert' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER test_fail_activity BEFORE INSERT ON activity FOR EACH ROW EXECUTE FUNCTION test_fail_doc_write('activity');
    CREATE TRIGGER test_fail_idempotency BEFORE UPDATE ON idempotency_keys FOR EACH ROW EXECUTE FUNCTION test_fail_doc_write('idempotency');
  `);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the docs rollback');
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

async function written() {
  const result = await testDb.pool.query<{ items: string; docs: string; activity: string; keys: string; next: string | null; title: string | null; revision: number | null }>(
    `SELECT (SELECT count(*) FROM items WHERE workspace_id = $1 AND type = 'doc') AS items,
            (SELECT count(*) FROM docs WHERE workspace_id = $1) AS docs,
            (SELECT count(*) FROM activity WHERE workspace_id = $1) AS activity,
            (SELECT count(*) FROM idempotency_keys WHERE workspace_id = $1) AS keys,
            (SELECT next_number FROM ref_counters WHERE workspace_id = $1 AND prefix = 'DOC') AS next,
            (SELECT title FROM items WHERE workspace_id = $1 AND type = 'doc' ORDER BY created_at LIMIT 1) AS title,
            (SELECT revision FROM items WHERE workspace_id = $1 AND type = 'doc' ORDER BY created_at LIMIT 1) AS revision`,
    [fx.workspaceId],
  );
  return result.rows[0];
}

const TITLE = 'Sensitive Title of the doc';
const TEXT = 'Sensitive Text of the doc';

describe('[core:doc-rollback] failure after the insert', () => {
  for (const stage of ['activity', 'idempotency'] as const) {
    it(`[core:doc-rollback] failure writing ${stage} undoes the item, the doc, the activity, the key and the ref counter, without leaking the title or the text, and the same key works afterwards`, async () => {
      const before = await written();
      await testDb.pool.query('INSERT INTO test_failure_target (workspace_id, stage) VALUES ($1, $2)', [fx.workspaceId, stage]);
      const input = { title: TITLE, location: { kind: 'space', id: fx.spaceId }, contentMd: TEXT } as const;

      const error = await rejectionOf(core.createDoc(fx.ctx, input, 'will-fail'));

      expect(error).toBeInstanceOf(PersistenceError);
      expect(error).toMatchObject({ code: 'P0001', message: 'database failure (SQLSTATE P0001)' });
      for (const leaked of [JSON.stringify(error), String(error)]) {
        expect(leaked).not.toContain('confidential');
      }
      expect(error).not.toHaveProperty('cause');
      expect(await written()).toEqual(before);

      await testDb.pool.query('DELETE FROM test_failure_target');
      const retried = await core.createDoc(fx.ctx, input, 'will-fail');
      expect(retried).toMatchObject({ replayed: false, response: { ref: 'DOC-1', revision: 1 } });
      expect(await written()).toMatchObject({ items: '1', docs: '1', activity: '1', keys: '1', next: '2' });
    });

    it(`[core:doc-rollback] failure writing ${stage} in the rename undoes the title, the revision, the activity and the key`, async () => {
      const { response } = await core.createDoc(fx.ctx, { title: 'Before', location: { kind: 'space', id: fx.spaceId } }, 'creates');
      const before = await written();
      const keysBefore = await idempotencyEntries(testDb.db, fx.workspaceId);
      await testDb.pool.query('INSERT INTO test_failure_target (workspace_id, stage) VALUES ($1, $2)', [fx.workspaceId, stage]);

      const error = await rejectionOf(core.renameDoc(fx.ctx, response.ref, { title: TITLE }, 'rename'));

      expect(error).toBeInstanceOf(PersistenceError);
      expect(String(error)).not.toContain('confidential');
      expect(await written()).toEqual(before);
      expect(before).toMatchObject({ title: 'Before', revision: 1 });
      expect(await idempotencyEntries(testDb.db, fx.workspaceId)).toEqual(keysBefore);

      await testDb.pool.query('DELETE FROM test_failure_target');
      expect((await core.renameDoc(fx.ctx, response.ref, { title: TITLE }, 'rename')).response).toMatchObject({ title: TITLE, revision: 2 });
    });
  }

  it('[core:doc-rollback] a failure in one workspace does not affect the creation in the other', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    await testDb.pool.query('INSERT INTO test_failure_target (workspace_id, stage) VALUES ($1, $2)', [fx.workspaceId, 'activity']);

    const failing = await rejectionOf(core.createDoc(fx.ctx, { title: TITLE, location: { kind: 'space', id: fx.spaceId } }, 'a'));
    const fine = await core.createDoc(other.ctx, { title: 'It works', location: { kind: 'space', id: other.spaceId } }, 'a');

    expect(failing).toBeInstanceOf(PersistenceError);
    expect(fine).toMatchObject({ replayed: false, response: { ref: 'DOC-1' } });
  });
});
