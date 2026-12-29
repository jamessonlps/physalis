import {
  createFolder,
  createList,
  createSpace,
  createWorkspace,
  expectPostgresRefusal,
  openTestDb,
  PG_ERROR,
  type TestDb,
} from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spaces, statuses } from './schema/index.ts';

let testDb: TestDb;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

describe('hierarchy: folder and list', () => {
  it('accepts a list directly in the space and a list in a folder of the same space', async () => {
    const workspace = await createWorkspace(testDb.db);
    const space = await createSpace(testDb.db, { workspaceId: workspace.id });
    const folder = await createFolder(testDb.db, { workspaceId: workspace.id, spaceId: space.id });

    const loose = await createList(testDb.db, { workspaceId: workspace.id, spaceId: space.id });
    const inFolder = await createList(testDb.db, {
      workspaceId: workspace.id,
      spaceId: space.id,
      folderId: folder.id,
    });

    expect(loose.list.folderId).toBeNull();
    expect(inFolder.list.folderId).toBe(folder.id);
  });

  it('refuses a list whose folder is in another space of the same workspace', async () => {
    const workspace = await createWorkspace(testDb.db);
    const space = await createSpace(testDb.db, { workspaceId: workspace.id });
    const otherSpace = await createSpace(testDb.db, { workspaceId: workspace.id, position: 'a1' });
    const folderInOtherSpace = await createFolder(testDb.db, { workspaceId: workspace.id, spaceId: otherSpace.id });

    await expectPostgresRefusal(
      createList(testDb.db, { workspaceId: workspace.id, spaceId: space.id, folderId: folderInOtherSpace.id }),
      { code: PG_ERROR.foreignKeyViolation, constraint: 'lists_folder_fk' },
    );
  });

  it('[db:cross-workspace] refuses a folder, list and status linked to another workspace', async () => {
    const a = await createWorkspace(testDb.db, { name: 'A' });
    const b = await createWorkspace(testDb.db, { name: 'B' });
    const spaceB = await createSpace(testDb.db, { workspaceId: b.id });
    const folderB = await createFolder(testDb.db, { workspaceId: b.id, spaceId: spaceB.id });
    const listB = await createList(testDb.db, { workspaceId: b.id, spaceId: spaceB.id });

    await expectPostgresRefusal(createFolder(testDb.db, { workspaceId: a.id, spaceId: spaceB.id }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'folders_space_fk',
    });
    await expectPostgresRefusal(createList(testDb.db, { workspaceId: a.id, spaceId: spaceB.id }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'lists_space_fk',
    });
    const spaceA = await createSpace(testDb.db, { workspaceId: a.id });
    await expectPostgresRefusal(
      createList(testDb.db, { workspaceId: a.id, spaceId: spaceA.id, folderId: folderB.id }),
      { code: PG_ERROR.foreignKeyViolation, constraint: 'lists_folder_fk' },
    );
    await expectPostgresRefusal(
      testDb.db.insert(statuses).values({
        workspaceId: a.id,
        listId: listB.list.id,
        name: 'Intruder',
        color: 'gray',
        group: 'active',
        position: 'b0',
      }),
      { code: PG_ERROR.foreignKeyViolation, constraint: 'statuses_list_fk' },
    );
  });

  it('requires a name with no spaces at the ends and up to 200 characters', async () => {
    const workspace = await createWorkspace(testDb.db);
    await expectPostgresRefusal(createSpace(testDb.db, { workspaceId: workspace.id, name: ' Product' }), {
      code: PG_ERROR.checkViolation,
      constraint: 'spaces_name_check',
    });
    await expectPostgresRefusal(createSpace(testDb.db, { workspaceId: workspace.id, name: '' }), {
      code: PG_ERROR.checkViolation,
      constraint: 'spaces_name_check',
    });
    const space = await createSpace(testDb.db, { workspaceId: workspace.id, name: 'x'.repeat(200) });
    await expectPostgresRefusal(createFolder(testDb.db, { workspaceId: workspace.id, spaceId: space.id, name: 'Folder ' }), {
      code: PG_ERROR.checkViolation,
      constraint: 'folders_name_check',
    });
    await expectPostgresRefusal(
      createList(testDb.db, { workspaceId: workspace.id, spaceId: space.id, name: 'x'.repeat(201) }),
      { code: PG_ERROR.checkViolation, constraint: 'lists_name_check' },
    );
  });

  it('the position of spaces, folders and lists is ordered by bytes', async () => {
    const workspace = await createWorkspace(testDb.db);
    for (const position of ['b', 'A', 'a']) {
      await createSpace(testDb.db, { workspaceId: workspace.id, position });
    }
    const ordered = await testDb.db
      .select({ position: spaces.position })
      .from(spaces)
      .where(eq(spaces.workspaceId, workspace.id))
      .orderBy(spaces.position);
    expect(ordered.map((row) => row.position)).toEqual(['A', 'a', 'b']);
  });
});

describe('[db:unique-default-status] default status', () => {
  it('every list created by the factory starts with one default status per group', async () => {
    const workspace = await createWorkspace(testDb.db);
    const space = await createSpace(testDb.db, { workspaceId: workspace.id });
    const { list } = await createList(testDb.db, { workspaceId: workspace.id, spaceId: space.id });

    const rows = await testDb.db
      .select({ name: statuses.name, group: statuses.group, isDefault: statuses.isDefault })
      .from(statuses)
      .where(eq(statuses.listId, list.id))
      .orderBy(statuses.position);

    expect(rows).toEqual([
      { name: 'To do', group: 'not_started', isDefault: true },
      { name: 'In progress', group: 'active', isDefault: true },
      { name: 'Done', group: 'closed', isDefault: true },
    ]);
  });

  it('[db:unique-default-status] refuses a second default status in the same group of the same list', async () => {
    const workspace = await createWorkspace(testDb.db);
    const space = await createSpace(testDb.db, { workspaceId: workspace.id });
    const { list } = await createList(testDb.db, { workspaceId: workspace.id, spaceId: space.id });

    await expectPostgresRefusal(
      testDb.db.insert(statuses).values({
        workspaceId: workspace.id,
        listId: list.id,
        name: 'Another pattern',
        color: 'red',
        group: 'active',
        position: 'a9',
        isDefault: true,
      }),
      { code: PG_ERROR.uniqueViolation, constraint: 'statuses_one_default_per_group_idx' },
    );
  });

  it('[db:unique-default-status] accepts several non-default statuses in the group and one default in another list', async () => {
    const workspace = await createWorkspace(testDb.db);
    const space = await createSpace(testDb.db, { workspaceId: workspace.id });
    const first = await createList(testDb.db, { workspaceId: workspace.id, spaceId: space.id });
    const second = await createList(testDb.db, { workspaceId: workspace.id, spaceId: space.id, position: 'a1' });

    await testDb.db.insert(statuses).values([
      { workspaceId: workspace.id, listId: first.list.id, name: 'In review', color: 'red', group: 'active', position: 'a8' },
      { workspaceId: workspace.id, listId: first.list.id, name: 'In test', color: 'green', group: 'active', position: 'a9' },
    ]);

    const inFirst = await testDb.db
      .select({ name: statuses.name })
      .from(statuses)
      .where(eq(statuses.listId, first.list.id))
      .orderBy(statuses.position);
    expect(inFirst.map((row) => row.name)).toEqual(['To do', 'In progress', 'Done', 'In review', 'In test']);
    expect(second.active.isDefault).toBe(true);
  });

  it('[db:unique-default-status] changing the default requires removing the old one first', async () => {
    const workspace = await createWorkspace(testDb.db);
    const space = await createSpace(testDb.db, { workspaceId: workspace.id });
    const { list, active } = await createList(testDb.db, { workspaceId: workspace.id, spaceId: space.id });
    const [extra] = await testDb.db
      .insert(statuses)
      .values({ workspaceId: workspace.id, listId: list.id, name: 'In review', color: 'red', group: 'active', position: 'a8' })
      .returning({ id: statuses.id });
    if (!extra) throw new Error('extra status not created');

    await expectPostgresRefusal(testDb.db.update(statuses).set({ isDefault: true }).where(eq(statuses.id, extra.id)), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'statuses_one_default_per_group_idx',
    });

    await testDb.db.transaction(async (tx) => {
      await tx.update(statuses).set({ isDefault: false }).where(eq(statuses.id, active.id));
      await tx.update(statuses).set({ isDefault: true }).where(eq(statuses.id, extra.id));
    });
    const [now] = await testDb.db.select({ isDefault: statuses.isDefault }).from(statuses).where(eq(statuses.id, extra.id));
    expect(now?.isDefault).toBe(true);
  });

  it('requires a name of up to 100 characters (the color comes from the palette: see [db:status-categorical-color])', async () => {
    const workspace = await createWorkspace(testDb.db);
    const space = await createSpace(testDb.db, { workspaceId: workspace.id });
    const { list } = await createList(testDb.db, { workspaceId: workspace.id, spaceId: space.id });
    const base = { workspaceId: workspace.id, listId: list.id, group: 'closed', position: 'b0' } as const;

    await expectPostgresRefusal(testDb.db.insert(statuses).values({ ...base, name: 'x'.repeat(101), color: 'red' }), {
      code: PG_ERROR.checkViolation,
      constraint: 'statuses_name_check',
    });
    const [ok] = await testDb.db
      .insert(statuses)
      .values({ ...base, name: 'x'.repeat(100), color: 'red' })
      .returning({ name: statuses.name, color: statuses.color });
    expect(ok).toEqual({ name: 'x'.repeat(100), color: 'red' });
  });
});
