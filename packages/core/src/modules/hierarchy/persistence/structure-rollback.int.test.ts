import {
  createCoreFixture,
  openTestDb,
  structureSnapshot,
  type CoreFixture,
  type StructureSnapshot,
  type TestDb,
} from '@physalis/testing';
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
    CREATE TABLE test_failure_target (
      workspace_id uuid PRIMARY KEY, stage text NOT NULL, relation text NOT NULL, min_rows integer NOT NULL
    );
    CREATE FUNCTION test_fail_after_insert() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE target record; seen integer;
    BEGIN
      SELECT * INTO target FROM test_failure_target WHERE workspace_id = NEW.workspace_id;
      IF NOT FOUND OR target.stage <> TG_ARGV[0] THEN RETURN NEW; END IF;
      EXECUTE format('SELECT count(*) FROM %I WHERE workspace_id = $1', target.relation) INTO seen USING NEW.workspace_id;
      IF seen < target.min_rows THEN
        RAISE EXCEPTION 'failure before the insert' USING ERRCODE = 'P0002';
      END IF;
      RAISE EXCEPTION 'failure caused after the insert' USING ERRCODE = 'P0001';
    END;
    $$;
    CREATE TRIGGER test_fail_statuses BEFORE INSERT ON statuses
      FOR EACH ROW EXECUTE FUNCTION test_fail_after_insert('statuses');
    CREATE TRIGGER test_fail_activity BEFORE INSERT ON activity
      FOR EACH ROW EXECUTE FUNCTION test_fail_after_insert('activity');
    CREATE TRIGGER test_fail_idempotency BEFORE UPDATE ON idempotency_keys
      FOR EACH ROW EXECUTE FUNCTION test_fail_after_insert('idempotency');
  `);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Structure workspace');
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

type Stage = 'statuses' | 'activity' | 'idempotency';

async function failAt(stage: Stage, relation: 'spaces' | 'folders' | 'lists' | 'statuses', minRows: number): Promise<void> {
  await testDb.pool.query('INSERT INTO test_failure_target (workspace_id, stage, relation, min_rows) VALUES ($1, $2, $3, $4)', [
    fx.workspaceId,
    stage,
    relation,
    minRows,
  ]);
}

const NAME = 'Name confidential of the structure';

describe('[core:structure-rollback] failure after the insert', () => {
  const cases = [
    {
      operation: 'create_space',
      stages: ['activity', 'idempotency'] as const,
      inserted: (before: StructureSnapshot) => ['spaces', before.spaces + 1] as const,
      run: (key: string) => core.createSpace(fx.ctx, { name: NAME }, key),
    },
    {
      operation: 'create_folder',
      stages: ['activity', 'idempotency'] as const,
      inserted: (before: StructureSnapshot) => ['folders', before.folders + 1] as const,
      run: (key: string) => core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: NAME }, key),
    },
    {
      operation: 'create_list',
      stages: ['statuses', 'activity', 'idempotency'] as const,
      inserted: (before: StructureSnapshot, stage: Stage) =>
        stage === 'statuses' ? (['lists', before.lists + 1] as const) : (['statuses', before.statuses + 3] as const),
      run: (key: string) => core.createList(fx.ctx, { spaceId: fx.spaceId, name: NAME }, key),
    },
  ];

  for (const { operation, stages, inserted, run } of cases) {
    for (const stage of stages) {
      it(`[core:structure-rollback] ${operation}: failing to write ${stage} after the insert undoes everything (structure, status, activity and idempotency), and the same key works afterwards`, async () => {
        const before = await structureSnapshot(testDb.db, fx.workspaceId);
        const [relation, minRows] = inserted(before, stage);
        await failAt(stage, relation, minRows);

        const error = await rejectionOf(run('will-fail'));

        expect(error).toBeInstanceOf(PersistenceError);
        expect(error).toMatchObject({ code: 'P0001', message: 'database failure (SQLSTATE P0001)' });
        expect(JSON.stringify(error)).not.toContain('confidential');
        expect(String(error)).not.toContain('confidential');
        expect(error).not.toHaveProperty('cause');
        expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
        const names = await testDb.pool.query(
          `SELECT 1 FROM spaces WHERE workspace_id = $2 AND name = $1 UNION ALL SELECT 1 FROM folders WHERE workspace_id = $2 AND name = $1
           UNION ALL SELECT 1 FROM lists WHERE workspace_id = $2 AND name = $1`,
          [NAME, fx.workspaceId],
        );
        expect(names.rowCount).toBe(0);

        await testDb.pool.query('DELETE FROM test_failure_target');
        const retried = await run('will-fail');
        expect(retried.replayed).toBe(false);
        expect(await structureSnapshot(testDb.db, fx.workspaceId)).toMatchObject({
          activity: before.activity + 1,
          idempotencyKeys: before.idempotencyKeys + 1,
        });
      });
    }
  }

  it('[core:structure-rollback] a failure in one workspace does not affect the creation in the other', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const before = await structureSnapshot(testDb.db, fx.workspaceId);
    await failAt('activity', 'spaces', before.spaces + 1);

    const failing = await rejectionOf(core.createSpace(fx.ctx, { name: NAME }, 'a'));
    const fine = await core.createSpace(other.ctx, { name: 'It works' }, 'a');

    expect(failing).toBeInstanceOf(PersistenceError);
    expect(fine.replayed).toBe(false);
    expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
  });
});
