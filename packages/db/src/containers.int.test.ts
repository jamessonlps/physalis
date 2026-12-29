import { createContentScope, createList, createSpace, createWorkspace, expectPostgresRefusal, openTestDb, PG_ERROR, type TestDb } from '@physalis/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { folders, lists, spaces } from './schema/index.ts';

let testDb: TestDb;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

describe('[db:archived-container] archiving of containers', () => {
  it('[db:archived-container] space, folder and list accept archived_at and refuse an archive before creation', async () => {
    const scope = await createContentScope(testDb.db);
    const tables = [
      { table: spaces, id: scope.spaceId, constraint: 'spaces_archived_check' },
      { table: folders, id: scope.folderId, constraint: 'folders_archived_check' },
      { table: lists, id: scope.listId, constraint: 'lists_archived_check' },
    ] as const;

    for (const { table, id, constraint } of tables) {
      const [row] = await testDb.db.select({ createdAt: table.createdAt, archivedAt: table.archivedAt }).from(table).where(eq(table.id, id));
      expect(row?.archivedAt).toBeNull();
      const created = row?.createdAt ?? new Date();

      await expectPostgresRefusal(
        testDb.db.update(table).set({ archivedAt: new Date(created.getTime() - 1000) }).where(eq(table.id, id)),
        { code: PG_ERROR.checkViolation, constraint },
      );

      await testDb.db.update(table).set({ archivedAt: sql`${table.createdAt}` }).where(eq(table.id, id));
      await testDb.db.update(table).set({ archivedAt: sql`${table.createdAt} + interval '1 minute'` }).where(eq(table.id, id));
      const [archived] = await testDb.db.select({ archivedAt: table.archivedAt }).from(table).where(eq(table.id, id));
      expect(archived?.archivedAt?.getTime()).toBe(created.getTime() + 60_000);
      await testDb.db.update(table).set({ archivedAt: null }).where(eq(table.id, id));
    }
  });
});

describe('[db:ai-policy-default] the space\'s AI policy', () => {
  it('[db:ai-policy-default] the space starts as allowed, accepts local_only and refuses a value outside the enum', async () => {
    const workspace = await createWorkspace(testDb.db);
    const space = await createSpace(testDb.db, { workspaceId: workspace.id });
    expect(space.aiPolicy).toBe('allowed');

    await testDb.db.update(spaces).set({ aiPolicy: 'local_only' }).where(eq(spaces.id, space.id));
    const [updated] = await testDb.db.select({ aiPolicy: spaces.aiPolicy }).from(spaces).where(eq(spaces.id, space.id));
    expect(updated?.aiPolicy).toBe('local_only');

    await expectPostgresRefusal(testDb.pool.query(`UPDATE spaces SET ai_policy = 'remote' WHERE id = $1`, [space.id]), {
      code: PG_ERROR.invalidTextRepresentation,
    });
    await expectPostgresRefusal(testDb.pool.query(`UPDATE spaces SET ai_policy = NULL WHERE id = $1`, [space.id]), {
      code: PG_ERROR.notNullViolation,
    });
  });

  it('the lists created together with the space do not change: the policy belongs to the space', async () => {
    const workspace = await createWorkspace(testDb.db);
    const space = await createSpace(testDb.db, { workspaceId: workspace.id });
    const { list } = await createList(testDb.db, { workspaceId: workspace.id, spaceId: space.id });
    expect(list.archivedAt).toBeNull();
  });
});
