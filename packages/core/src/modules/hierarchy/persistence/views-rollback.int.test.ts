import { ViewOptions } from '@physalis/contracts';
import { fieldDefs, tags, views } from '@physalis/db';
import { createCoreFixture, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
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
    CREATE FUNCTION test_fail_view_update() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM test_failure_target WHERE workspace_id = NEW.workspace_id) THEN
        RAISE EXCEPTION 'failure caused when pruning the view' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER test_fail_view_update BEFORE UPDATE ON views FOR EACH ROW EXECUTE FUNCTION test_fail_view_update();
  `);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the rollback of the views');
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

const opts = (patch: Record<string, unknown>) =>
  ViewOptions.parse({ version: 1, sort: 'manual', groupBy: 'status', columns: [], priorities: [], types: [], showClosed: true, tagIds: [], cardFieldIds: [], query: '', filter: null, ...patch });

describe('[core:view-prune-atomic] the prune and the deletion are a single transaction', () => {
  it('[core:view-prune-atomic] if the view prune fails, the tag stays, the view stays as it was and the same key works afterwards', async () => {
    const tagId = (await core.createTag(fx.ctx, { name: 'Tag', color: 'blue' }, randomUUID())).response.id;
    const view = (await core.createView(fx.ctx, fx.listId, { kind: 'list', name: 'With tag', options: opts({ tagIds: [tagId] }) }, randomUUID())).response;
    await testDb.pool.query('INSERT INTO test_failure_target (workspace_id) VALUES ($1)', [fx.workspaceId]);

    const error = await rejectionOf(core.deleteTag(fx.ctx, tagId, 'will-fail'));

    expect(error).toBeInstanceOf(PersistenceError);
    expect(error).toMatchObject({ code: 'P0001' });
    expect(await testDb.db.select({ id: tags.id }).from(tags).where(eq(tags.id, tagId))).toHaveLength(1);
    expect((await core.listViews(fx.ctx, fx.listId)).items).toEqual([view]);

    await testDb.pool.query('DELETE FROM test_failure_target');
    expect((await core.deleteTag(fx.ctx, tagId, 'will-fail')).replayed).toBe(false);
    expect((await core.listViews(fx.ctx, fx.listId)).items[0]?.options.tagIds).toEqual([]);
  });

  it('[core:view-prune-atomic] if the view prune fails, the field keeps its options and the view stays as it was', async () => {
    const fieldId = (await core.createField(fx.ctx, { name: 'Field', type: 'dropdown', options: [{ label: 'High', color: 'red' }], listIds: [fx.listId] }, randomUUID())).response.id;
    const view = (await core.createView(fx.ctx, fx.listId, { kind: 'board', name: 'With field', options: opts({ cardFieldIds: [fieldId], groupBy: `field:${fieldId}` }) }, randomUUID())).response;
    await testDb.pool.query('INSERT INTO test_failure_target (workspace_id) VALUES ($1)', [fx.workspaceId]);

    const error = await rejectionOf(core.deleteField(fx.ctx, fieldId, 'will-fail'));

    expect(error).toBeInstanceOf(PersistenceError);
    expect(await testDb.db.select({ id: fieldDefs.id }).from(fieldDefs).where(eq(fieldDefs.id, fieldId))).toHaveLength(1);
    expect((await core.listFields(fx.ctx)).items[0]?.options).toHaveLength(1);
    expect(await testDb.db.select({ revision: views.revision }).from(views).where(eq(views.id, view.id))).toEqual([{ revision: 1 }]);
    expect((await core.listViews(fx.ctx, fx.listId)).items).toEqual([view]);
  });
});
