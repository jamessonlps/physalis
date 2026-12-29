import { randomUUID } from 'node:crypto';
import {
  createFolder,
  createSpace,
  createWorkspace,
  expectPostgresRefusal,
  openTestDb,
  PG_ERROR,
  queryRows,
  type TestDb,
} from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let testDb: TestDb;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

function insertFolder(row: { id: string; workspaceId: string; spaceId: string; parentFolderId: string | null; path: string }) {
  return testDb.pool.query(
    `INSERT INTO folders (id, workspace_id, space_id, parent_folder_id, path_ids, name, position) VALUES ($1, $2, $3, $4, ${row.path}, 'Folder by hand', 'a0')`,
    [row.id, row.workspaceId, row.spaceId, row.parentFolderId],
  );
}

async function fourLevels() {
  const workspace = await createWorkspace(testDb.db);
  const space = await createSpace(testDb.db, { workspaceId: workspace.id });
  const first = await createFolder(testDb.db, { workspaceId: workspace.id, spaceId: space.id, name: 'Level 1' });
  const second = await createFolder(testDb.db, { workspaceId: workspace.id, spaceId: space.id, parentFolderId: first.id, name: 'Level 2' });
  const third = await createFolder(testDb.db, { workspaceId: workspace.id, spaceId: space.id, parentFolderId: second.id, name: 'Level 3' });
  const fourth = await createFolder(testDb.db, { workspaceId: workspace.id, spaceId: space.id, parentFolderId: third.id, name: 'Level 4' });
  return { workspace, space, first, second, third, fourth };
}

describe('[db:folder-depth] the folder tree held by the database (materialized path)', () => {
  it('[db:folder-depth] a subfolder carries the path of its parent plus its own id, and the parent path is generated', async () => {
    const { first, second, fourth } = await fourLevels();

    expect(first.pathIds).toEqual([first.id]);
    expect(first.parentFolderId).toBeNull();
    expect(first.parentPathIds).toBeNull();
    expect(second.pathIds).toEqual([first.id, second.id]);
    expect(second.parentPathIds).toEqual([first.id]);
    expect(fourth.pathIds).toHaveLength(4);
    expect(fourth.pathIds.at(-1)).toBe(fourth.id);
  });

  it('[db:folder-depth] refuses the fifth level', async () => {
    const { workspace, space, fourth } = await fourLevels();

    await expectPostgresRefusal(
      testDb.pool.query(
        `INSERT INTO folders (id, workspace_id, space_id, parent_folder_id, path_ids, name, position) VALUES ($1, $2, $3, $4, $5::uuid[] || $1::uuid, 'Fifth', 'a0')`,
        [randomUUID(), workspace.id, space.id, fourth.id, fourth.pathIds],
      ),
      { code: PG_ERROR.checkViolation, constraint: 'folders_depth_check' },
    );
  });

  it('[db:folder-depth] refuses a parent in another space, a path that is not the parent\'s plus the id and a parent that is not the second to last', async () => {
    const { workspace, space, first, second } = await fourLevels();
    const otherSpace = await createSpace(testDb.db, { workspaceId: workspace.id, name: 'Another space' });

    await expectPostgresRefusal(
      insertFolder({ id: randomUUID(), workspaceId: workspace.id, spaceId: otherSpace.id, parentFolderId: first.id, path: `ARRAY['${first.id}'::uuid, $1::uuid]` }),
      { code: PG_ERROR.foreignKeyViolation, constraint: 'folders_parent_fk' },
    );
    await expectPostgresRefusal(
      insertFolder({ id: randomUUID(), workspaceId: workspace.id, spaceId: space.id, parentFolderId: second.id, path: `ARRAY['${second.id}'::uuid, $1::uuid]` }),
      { code: PG_ERROR.foreignKeyViolation, constraint: 'folders_parent_fk' },
    );
    await expectPostgresRefusal(
      insertFolder({ id: randomUUID(), workspaceId: workspace.id, spaceId: space.id, parentFolderId: second.id, path: `ARRAY['${first.id}'::uuid, $1::uuid]` }),
      { code: PG_ERROR.checkViolation, constraint: 'folders_parent_penultimate_check' },
    );
    await expectPostgresRefusal(
      insertFolder({ id: randomUUID(), workspaceId: workspace.id, spaceId: space.id, parentFolderId: first.id, path: `ARRAY[$1::uuid]` }),
      { code: PG_ERROR.checkViolation, constraint: 'folders_parent_null_check' },
    );
    await expectPostgresRefusal(
      insertFolder({ id: randomUUID(), workspaceId: workspace.id, spaceId: space.id, parentFolderId: null, path: `ARRAY['${first.id}'::uuid]` }),
      { code: PG_ERROR.checkViolation, constraint: 'folders_path_last_check' },
    );
  });

  it('[db:folder-depth] refuses a cycle within the limit, by the parent foreign key', async () => {
    const workspace = await createWorkspace(testDb.db);
    const space = await createSpace(testDb.db, { workspaceId: workspace.id });
    const a = await createFolder(testDb.db, { workspaceId: workspace.id, spaceId: space.id, name: 'A' });
    const b = await createFolder(testDb.db, { workspaceId: workspace.id, spaceId: space.id, name: 'B' });

    await expectPostgresRefusal(
      testDb.pool.query(
        `UPDATE folders SET path_ids = CASE id WHEN $1::uuid THEN ARRAY[$2::uuid, $1::uuid] ELSE ARRAY[$1::uuid, $2::uuid] END,
           parent_folder_id = CASE id WHEN $1::uuid THEN $2::uuid ELSE $1::uuid END
         WHERE id IN ($1, $2)`,
        [a.id, b.id],
      ),
      { code: PG_ERROR.foreignKeyViolation, constraint: 'folders_parent_fk' },
    );
    await expectPostgresRefusal(
      testDb.pool.query(`UPDATE folders SET path_ids = ARRAY[$1::uuid, $1::uuid], parent_folder_id = $1 WHERE id = $1`, [a.id]),
      { code: PG_ERROR.foreignKeyViolation, constraint: 'folders_parent_fk' },
    );
  });

  it('[db:folder-depth] refuses an array out of shape: a null element, two dimensions and another lower bound', async () => {
    const { workspace, space, first } = await fourLevels();

    await expectPostgresRefusal(
      insertFolder({ id: randomUUID(), workspaceId: workspace.id, spaceId: space.id, parentFolderId: first.id, path: `ARRAY[NULL, $1::uuid]` }),
      { code: PG_ERROR.checkViolation, constraint: 'folders_path_shape_check' },
    );
    await expectPostgresRefusal(
      insertFolder({ id: randomUUID(), workspaceId: workspace.id, spaceId: space.id, parentFolderId: null, path: `ARRAY[ARRAY[$1::uuid]]` }),
      { code: PG_ERROR.checkViolation, constraint: 'folders_path_shape_check' },
    );
    await expectPostgresRefusal(
      insertFolder({ id: randomUUID(), workspaceId: workspace.id, spaceId: space.id, parentFolderId: null, path: `('[0:0]={' || $1::uuid::text || '}')::uuid[]` }),
      { code: PG_ERROR.checkViolation, constraint: 'folders_path_shape_check' },
    );
  });

  it('[db:folder-depth] accepts moving a whole subtree in one statement (the foreign keys are checked at its end)', async () => {
    const { workspace, space, second, third, fourth } = await fourLevels();
    const target = await createFolder(testDb.db, { workspaceId: workspace.id, spaceId: space.id, name: 'Destination' });

    await testDb.pool.query(
      `UPDATE folders SET path_ids = ARRAY[$1::uuid] || path_ids[array_position(path_ids, $2::uuid):],
         parent_folder_id = CASE id WHEN $2::uuid THEN $1::uuid ELSE parent_folder_id END
       WHERE path_ids @> ARRAY[$2::uuid]`,
      [target.id, third.id],
    );

    const rows = await queryRows(testDb.connectionString, `SELECT id, path_ids::text[] AS path_ids, parent_folder_id FROM folders WHERE id IN ($1, $2) ORDER BY cardinality(path_ids)`, [
      third.id,
      fourth.id,
    ]);
    expect(rows).toEqual([
      { id: third.id, path_ids: [target.id, third.id], parent_folder_id: target.id },
      { id: fourth.id, path_ids: [target.id, third.id, fourth.id], parent_folder_id: third.id },
    ]);
    expect(second.id).not.toBe(target.id);
  });
});
