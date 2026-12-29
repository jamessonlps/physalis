import { createUserActor, createWorkspace, expectPostgresRefusal, insertItemRow, openTestDb, PG_ERROR, type TestDb } from '@physalis/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activity, items } from './schema/index.ts';

let testDb: TestDb;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

async function scope(name: string) {
  const workspace = await createWorkspace(testDb.db, { name });
  const { actor } = await createUserActor(testDb.db, { workspaceId: workspace.id });
  const item = await insertItemRow(testDb.db, { workspaceId: workspace.id, authorActorId: actor.id });
  return { workspaceId: workspace.id, actorId: actor.id, itemId: item.id };
}

describe('[db:trash-actor-and-index] who deleted the task, and the "Trash" index', () => {
  it('[db:trash-actor-and-index] the actor who deleted it is an actor of the same workspace: one from another workspace is refused by the composite key', async () => {
    const mine = await scope('Aurora');
    const other = await scope('Breeze');

    await testDb.db.update(items).set({ deletedAt: sql`now()`, deletedByActorId: mine.actorId }).where(eq(items.id, mine.itemId));
    const [row] = await testDb.db.select({ by: items.deletedByActorId }).from(items).where(eq(items.id, mine.itemId));
    expect(row?.by).toBe(mine.actorId);

    await expectPostgresRefusal(testDb.db.update(items).set({ deletedAt: sql`now()`, deletedByActorId: other.actorId }).where(eq(items.id, mine.itemId)), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'items_deleted_by_fk',
    });
  });

  it('[db:trash-actor-and-index] an actor without the deletion date is refused, and a deletion without an actor (the chat conversation) still counts', async () => {
    const mine = await scope('Cecilia');

    await expectPostgresRefusal(testDb.db.update(items).set({ deletedByActorId: mine.actorId }).where(eq(items.id, mine.itemId)), {
      code: PG_ERROR.checkViolation,
      constraint: 'items_deleted_by_check',
    });
    await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, mine.itemId));
    const [row] = await testDb.db.select({ at: items.deletedAt, by: items.deletedByActorId }).from(items).where(eq(items.id, mine.itemId));
    expect(row?.at).not.toBeNull();
    expect(row?.by).toBeNull();
  });

  it('[db:trash-actor-and-index] the "Trash" index is per workspace and deletion instant, and covers only deleted rows', async () => {
    const result = await testDb.db.execute(sql`SELECT indexdef FROM pg_indexes WHERE indexname = 'items_trash_idx'`);
    const definition = String(result.rows[0]?.['indexdef']);
    expect(definition).toContain('(workspace_id, deleted_at)');
    expect(definition).toContain('WHERE (deleted_at IS NOT NULL)');
  });
});

describe('[db:trash-activity-detached-item] the activity stays insert-only, with the purge as its only exception', () => {
  async function logged(scoped: Awaited<ReturnType<typeof scope>>) {
    const [row] = await testDb.db
      .insert(activity)
      .values({ workspaceId: scoped.workspaceId, actorId: scoped.actorId, operation: 'create_task', itemId: scoped.itemId, after: { title: 'Secret' }, revision: 1 })
      .returning();
    if (row === undefined) throw new Error('activity not stored');
    return row;
  }

  it('[db:trash-activity-detached-item] without the purge setting, releasing the item_id is refused; with it, only item_id, before and after change', async () => {
    const scoped = await scope('Dora');
    const row = await logged(scoped);

    await expectPostgresRefusal(testDb.db.update(activity).set({ itemId: null }).where(eq(activity.id, row.id)), { code: PG_ERROR.restrictViolation });

    await testDb.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('physalis.activity_scrub', 'on', true)`);
      await tx.update(activity).set({ itemId: null, before: { ref: 'TASK-1' }, after: null }).where(eq(activity.id, row.id));
    });
    const [scrubbed] = await testDb.db.select().from(activity).where(eq(activity.id, row.id));
    expect(scrubbed).toMatchObject({ itemId: null, before: { ref: 'TASK-1' }, after: null, operation: 'create_task', revision: 1, actorId: scoped.actorId });
  });

  it('[db:trash-activity-detached-item] the permission only holds for the transaction that set the configuration: in a new transaction, the same UPDATE is refused again', async () => {
    const scoped = await scope('Flavia');
    const first = await logged(scoped);
    const second = await logged(scoped);

    await testDb.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('physalis.activity_scrub', 'on', true)`);
      await tx.update(activity).set({ itemId: null }).where(eq(activity.id, first.id));
    });

    await expectPostgresRefusal(testDb.db.update(activity).set({ itemId: null }).where(eq(activity.id, second.id)), { code: PG_ERROR.restrictViolation });
    const [still] = await testDb.db.select({ itemId: activity.itemId }).from(activity).where(eq(activity.id, second.id));
    expect(still?.itemId).toBe(scoped.itemId);
    const shown = await testDb.db.execute(sql`select coalesce(current_setting('physalis.activity_scrub', true), '') as value`);
    expect(shown.rows[0]?.['value']).not.toBe('on');
  });

  it('[db:trash-activity-detached-item] even with the setting, changing another column, linking an item or deleting the row remains refused', async () => {
    const scoped = await scope('Elisa');
    const row = await logged(scoped);
    const attempt = (work: (tx: Parameters<Parameters<typeof testDb.db.transaction>[0]>[0]) => Promise<unknown>) =>
      testDb.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('physalis.activity_scrub', 'on', true)`);
        await work(tx);
      });

    await expectPostgresRefusal(attempt((tx) => tx.update(activity).set({ itemId: null, operation: 'another' }).where(eq(activity.id, row.id))), { code: PG_ERROR.restrictViolation });
    await expectPostgresRefusal(attempt((tx) => tx.update(activity).set({ after: { v: 2 } }).where(eq(activity.id, row.id))), { code: PG_ERROR.restrictViolation });
    await expectPostgresRefusal(attempt((tx) => tx.delete(activity).where(eq(activity.id, row.id))), { code: PG_ERROR.restrictViolation });
    await expectPostgresRefusal(attempt((tx) => tx.execute(sql`TRUNCATE activity, chat_task_edits, chat_doc_actions, chat_doc_edits, chat_structure_actions`)), { code: PG_ERROR.restrictViolation });
    const [still] = await testDb.db.select().from(activity).where(eq(activity.id, row.id));
    expect(still).toMatchObject({ itemId: scoped.itemId, after: { title: 'Secret' } });
    await testDb.db.update(items).set({ title: 'Still exists' }).where(eq(items.id, scoped.itemId));
    const loose = await testDb.db.insert(activity).values({ workspaceId: scoped.workspaceId, actorId: scoped.actorId, operation: 'purge_task', itemId: null }).returning();
    await expectPostgresRefusal(attempt((tx) => tx.update(activity).set({ itemId: scoped.itemId }).where(eq(activity.id, loose[0]?.id ?? ''))), { code: PG_ERROR.restrictViolation });
  });
});
