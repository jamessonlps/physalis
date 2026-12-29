import type { DomainError } from '@physalis/contracts';
import { randomUUID } from 'node:crypto';
import {
  createAgentActor,
  createCoreFixture,
  createFolder,
  createSpace,
  grantAgentSession,
  listStatuses,
  openTestDb,
  structureActivity,
  structureSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Core } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { createTask } from '../../tasks/index.ts';
import { getHierarchy } from './hierarchy.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Structure workspace');
});

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('should refuse');
}

async function domainErrorOf(promise: Promise<unknown>): Promise<DomainError> {
  const error = await rejectionOf(promise);
  if (!(error instanceof DomainFailure)) throw error;
  return error.error;
}

function byBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

async function positionOf(table: 'spaces' | 'folders' | 'lists', id: string): Promise<string> {
  const result = await testDb.pool.query<{ position: string }>(`SELECT position FROM ${table} WHERE id = $1`, [id]);
  const row = result.rows[0];
  if (row === undefined) throw new Error('row not found');
  return row.position;
}

describe('[core:create-space] create_space', () => {
  it('[core:create-space] writes the space with the normalized name, returns only the id, and the activity stores the state afterwards with the trace_id', async () => {
    const before = await structureSnapshot(testDb.db, fx.workspaceId);
    const traceId = 'a'.repeat(32);

    const { response, replayed } = await core.createSpace(
      { ...fx.ctx, traceId },
      { name: `  Marketing and Café  ` },
      'space-1',
    );

    expect(replayed).toBe(false);
    expect(Object.keys(response)).toEqual(['id']);
    const stored = await testDb.pool.query<{ name: string; workspace_id: string }>('SELECT name, workspace_id FROM spaces WHERE id = $1', [
      response.id,
    ]);
    expect(stored.rows).toEqual([{ name: 'Marketing and Café', workspace_id: fx.workspaceId }]);
    expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual({
      ...before,
      spaces: before.spaces + 1,
      activity: before.activity + 1,
      idempotencyKeys: before.idempotencyKeys + 1,
    });
    expect(await structureActivity(testDb.db, fx.workspaceId)).toEqual([
      {
        actorId: fx.actorId,
        operation: 'create_space',
        before: null,
        after: { id: response.id, name: 'Marketing and Café' },
        revision: null,
        traceId,
      },
    ]);
    const item = await testDb.pool.query('SELECT count(*)::int AS total FROM items WHERE workspace_id = $1', [fx.workspaceId]);
    expect(item.rows).toEqual([{ total: 0 }]);
  });

  it('[core:create-space] each new space goes to the end of the workspace\'s spaces, by the position\'s bytes', async () => {
    const odd = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Order by bytes', position: 'Zz' });
    const first = await core.createSpace(fx.ctx, { name: 'First' }, 'end-1');
    const second = await core.createSpace(fx.ctx, { name: 'Second' }, 'end-2');

    const positions = [
      await positionOf('spaces', fx.spaceId),
      odd.position,
      await positionOf('spaces', first.response.id),
      await positionOf('spaces', second.response.id),
    ];
    expect(byBytes(positions[2] ?? '', positions[0] ?? '')).toBeGreaterThan(0);
    expect(byBytes(positions[3] ?? '', positions[2] ?? '')).toBeGreaterThan(0);
    expect(new Set(positions).size).toBe(4);
  });

  it('[core:create-space] the first space of an empty workspace takes the first position and another workspace does not interfere', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    await core.createSpace(other.ctx, { name: 'Of the other one' }, 'x-1');
    await core.createSpace(other.ctx, { name: 'Of the other one, again' }, 'x-2');

    const created = await core.createSpace(fx.ctx, { name: 'Of the first' }, 'x-3');

    expect(await positionOf('spaces', created.response.id)).toBe('a1');
  });

  it('[core:create-space] an agent also creates, and the activity stores the agent as the author', async () => {
    const agent = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const { response } = await core.createSpace(agent.ctx, { name: 'Of the agent' }, 'agent-1');

    const [entry] = await structureActivity(testDb.db, fx.workspaceId);
    expect(entry).toMatchObject({ actorId: fx.agentActorId, operation: 'create_space', after: { id: response.id, name: 'Of the agent' } });
  });

  it('[core:create-space] an empty, too large or NUL name is validation on name, writing nothing, not even the key', async () => {
    const before = await structureSnapshot(testDb.db, fx.workspaceId);

    for (const name of ['   ', 'x'.repeat(201), 'a\u0000b']) {
      const error = await rejectionOf(core.createSpace(fx.ctx, { name }, 'invalid'));
      expect(error).toBeInstanceOf(DomainFailure);
      expect(error).toMatchObject({ error: { kind: 'validation', issues: [{ path: ['name'] }] } });
    }
    expect(await rejectionOf(core.createSpace(fx.ctx, { name: 'ok' }, 'key with space'))).toMatchObject({
      error: { kind: 'validation', issues: [{ path: ['idempotencyKey'] }] },
    });

    expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
  });

  it('[core:create-space] an actor from another workspace is forbidden, writing nothing', async () => {
    const outsider = await createCoreFixture(testDb.db, 'Stranger');
    const before = await structureSnapshot(testDb.db, fx.workspaceId);

    const error = await rejectionOf(core.createSpace({ workspaceId: fx.workspaceId, actorId: outsider.actorId }, { name: 'Intruder' }, 'k'));

    expect(error).toMatchObject({ error: { kind: 'forbidden' } });
    expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
  });
});

describe('[core:create-folder] create_folder', () => {
  it('[core:create-folder] writes the folder in the space, at the end of its folders, and the activity stores id, name, space and parent folder', async () => {
    const first = await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: ' Q4 ' }, 'folder-1');
    const second = await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Q1' }, 'folder-2');
    const otherSpace = await core.createSpace(fx.ctx, { name: 'Another space' }, 'folder-space');
    const inOtherSpace = await core.createFolder(fx.ctx, { spaceId: otherSpace.response.id, name: 'Q4' }, 'folder-3');

    expect(first.replayed).toBe(false);
    expect(Object.keys(first.response)).toEqual(['id']);
    const stored = await testDb.pool.query<{ name: string; space_id: string }>('SELECT name, space_id FROM folders WHERE id = $1', [
      first.response.id,
    ]);
    expect(stored.rows).toEqual([{ name: 'Q4', space_id: fx.spaceId }]);
    expect(byBytes(await positionOf('folders', second.response.id), await positionOf('folders', first.response.id))).toBeGreaterThan(0);
    expect(await positionOf('folders', inOtherSpace.response.id)).toBe(await positionOf('folders', first.response.id));
    const entries = (await structureActivity(testDb.db, fx.workspaceId)).filter((entry) => entry.operation === 'create_folder');
    expect(entries.map((entry) => entry.after)).toEqual([
      { id: first.response.id, name: 'Q4', spaceId: fx.spaceId, parentFolderId: null },
      { id: second.response.id, name: 'Q1', spaceId: fx.spaceId, parentFolderId: null },
      { id: inOtherSpace.response.id, name: 'Q4', spaceId: otherSpace.response.id, parentFolderId: null },
    ]);
    expect(entries.every((entry) => entry.before === null && entry.revision === null && entry.actorId === fx.actorId)).toBe(true);
  });

  it('[core:create-folder] a nonexistent space is not_found space and nothing is written', async () => {
    const before = await structureSnapshot(testDb.db, fx.workspaceId);

    const error = await rejectionOf(core.createFolder(fx.ctx, { spaceId: randomUUID(), name: 'No space' }, 'folder-without-space'));

    expect(error).toBeInstanceOf(DomainFailure);
    expect(error).toMatchObject({ error: { kind: 'not_found', resource: 'space' } });
    expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
  });

  it('[core:create-folder] an invalid name is validation on name', async () => {
    expect(await rejectionOf(core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: '' }, 'folder-empty'))).toMatchObject({
      error: { kind: 'validation', issues: [{ path: ['name'], code: 'too_small' }] },
    });
  });
});

describe('[core:create-list-with-status] create_list', () => {
  it('[core:create-list-with-status] the list is born with the three default statuses, one per group, each the default of its group', async () => {
    const { response } = await core.createList(fx.ctx, { spaceId: fx.spaceId, name: 'Backlog' }, 'list-1');

    expect(await listStatuses(testDb.db, fx.workspaceId, response.id)).toEqual([
      { name: 'To do', group: 'not_started', color: 'gray', position: 'a0', isDefault: true },
      { name: 'In progress', group: 'active', color: 'blue', position: 'a1', isDefault: true },
      { name: 'Done', group: 'closed', color: 'green', position: 'a2', isDefault: true },
    ]);
  });

  it('[core:create-list-with-status] create_task without a status in the new list falls to its default not_started status', async () => {
    const { response } = await core.createList(fx.ctx, { spaceId: fx.spaceId, name: 'Backlog' }, 'list-2');
    const other = await core.createList(fx.ctx, { spaceId: fx.spaceId, name: 'Other' }, 'list-3');

    const created = await createTask(testDb.db, fx.ctx, { listId: response.id, title: 'First task' }, 'task-1');

    const row = await testDb.pool.query<{ status_id: string; name: string; group: string; list_id: string }>(
      `SELECT t.status_id, s.name, s."group", s.list_id FROM tasks t JOIN statuses s ON s.workspace_id = t.workspace_id AND s.id = t.status_id
       WHERE t.item_id = $1`,
      [created.id],
    );
    expect(row.rows).toEqual([{ status_id: row.rows[0]?.status_id, name: 'To do', group: 'not_started', list_id: response.id }]);
    expect(row.rows[0]?.list_id).not.toBe(other.response.id);
  });

  it('[core:create-list-with-status] creates directly in the space (folderId missing or null) and inside the folder, and the activity stores the parent', async () => {
    const folder = await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Folder' }, 'list-folder');

    const direct = await core.createList(fx.ctx, { spaceId: fx.spaceId, name: 'Direct' }, 'list-4');
    const nulled = await core.createList(fx.ctx, { spaceId: fx.spaceId, folderId: null, name: 'Direct with null' }, 'list-5');
    const inFolder = await core.createList(fx.ctx, { spaceId: fx.spaceId, folderId: folder.response.id, name: 'In the folder' }, 'list-6');

    const rows = await testDb.pool.query<{ id: string; folder_id: string | null; space_id: string }>(
      'SELECT id, folder_id, space_id FROM lists WHERE id = ANY($1) ORDER BY name',
      [[direct.response.id, nulled.response.id, inFolder.response.id]],
    );
    expect(rows.rows).toEqual([
      { id: direct.response.id, folder_id: null, space_id: fx.spaceId },
      { id: nulled.response.id, folder_id: null, space_id: fx.spaceId },
      { id: inFolder.response.id, folder_id: folder.response.id, space_id: fx.spaceId },
    ]);
    const entries = (await structureActivity(testDb.db, fx.workspaceId)).filter((entry) => entry.operation === 'create_list');
    expect(entries.map((entry) => entry.after)).toEqual([
      { id: direct.response.id, name: 'Direct', spaceId: fx.spaceId, folderId: null },
      { id: nulled.response.id, name: 'Direct with null', spaceId: fx.spaceId, folderId: null },
      { id: inFolder.response.id, name: 'In the folder', spaceId: fx.spaceId, folderId: folder.response.id },
    ]);
  });

  it('[core:create-list-with-status] each level numbers its own lists: the ones in the folder and the direct ones in the space do not mix', async () => {
    const folder = await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Folder' }, 'level-folder');
    const folderTwo = await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Other folder' }, 'level-folder-2');

    const directA = await core.createList(fx.ctx, { spaceId: fx.spaceId, name: 'A' }, 'level-1');
    const inFolderA = await core.createList(fx.ctx, { spaceId: fx.spaceId, folderId: folder.response.id, name: 'B' }, 'level-2');
    const directB = await core.createList(fx.ctx, { spaceId: fx.spaceId, name: 'C' }, 'level-3');
    const inFolderB = await core.createList(fx.ctx, { spaceId: fx.spaceId, folderId: folder.response.id, name: 'D' }, 'level-4');
    const inOtherFolder = await core.createList(fx.ctx, { spaceId: fx.spaceId, folderId: folderTwo.response.id, name: 'E' }, 'level-5');

    const position = (created: { response: { id: string } }) => positionOf('lists', created.response.id);
    expect(await position(directA)).toBe('a1');
    expect(await position(directB)).toBe('a2');
    expect(await position(inFolderA)).toBe('a0');
    expect(await position(inFolderB)).toBe('a1');
    expect(await position(inOtherFolder)).toBe('a0');
  });

  it('[core:create-list-with-status] a folder from another space of the same workspace is validation folder_outside_space on folderId, writing nothing', async () => {
    const otherSpace = await core.createSpace(fx.ctx, { name: 'Another space' }, 'outside-space');
    const folder = await core.createFolder(fx.ctx, { spaceId: otherSpace.response.id, name: "The other's folder" }, 'outside-folder');
    const before = await structureSnapshot(testDb.db, fx.workspaceId);

    const error = await rejectionOf(core.createList(fx.ctx, { spaceId: fx.spaceId, folderId: folder.response.id, name: 'List' }, 'outside-list'));

    expect(error).toBeInstanceOf(DomainFailure);
    expect(error).toMatchObject({ error: { kind: 'validation', issues: [{ path: ['folderId'], code: 'folder_outside_space' }] } });
    expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
  });

  it('[core:create-list-with-status] a nonexistent space or folder is not_found, and the space is checked before the folder', async () => {
    expect(await rejectionOf(core.createList(fx.ctx, { spaceId: randomUUID(), name: 'List' }, 'nf-1'))).toMatchObject({
      error: { kind: 'not_found', resource: 'space' },
    });
    expect(await rejectionOf(core.createList(fx.ctx, { spaceId: fx.spaceId, folderId: randomUUID(), name: 'List' }, 'nf-2'))).toMatchObject({
      error: { kind: 'not_found', resource: 'folder' },
    });
    expect(
      await rejectionOf(core.createList(fx.ctx, { spaceId: randomUUID(), folderId: randomUUID(), name: 'List' }, 'nf-3')),
    ).toMatchObject({ error: { kind: 'not_found', resource: 'space' } });
  });
});

describe('[core:structure-cross-workspace] structure of another workspace', () => {
  it('[core:structure-cross-workspace] a space or folder from another workspace is not_found (not forbidden), writing nothing in either one', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const foreignFolder = await createFolder(testDb.db, { workspaceId: other.workspaceId, spaceId: other.spaceId });
    const mine = await structureSnapshot(testDb.db, fx.workspaceId);
    const theirs = await structureSnapshot(testDb.db, other.workspaceId);

    const foreignSpaceForFolder = await rejectionOf(core.createFolder(fx.ctx, { spaceId: other.spaceId, name: 'Folder' }, 'cruz-1'));
    const foreignSpaceForList = await rejectionOf(core.createList(fx.ctx, { spaceId: other.spaceId, name: 'List' }, 'cruz-2'));
    const foreignFolderForList = await rejectionOf(
      core.createList(fx.ctx, { spaceId: fx.spaceId, folderId: foreignFolder.id, name: 'List' }, 'cruz-3'),
    );
    const bothForeign = await rejectionOf(
      core.createList(fx.ctx, { spaceId: other.spaceId, folderId: foreignFolder.id, name: 'List' }, 'cruz-4'),
    );

    expect(foreignSpaceForFolder).toMatchObject({ error: { kind: 'not_found', resource: 'space' } });
    expect(foreignSpaceForList).toMatchObject({ error: { kind: 'not_found', resource: 'space' } });
    expect(foreignFolderForList).toMatchObject({ error: { kind: 'not_found', resource: 'folder' } });
    expect(bothForeign).toMatchObject({ error: { kind: 'not_found', resource: 'space' } });
    expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual(mine);
    expect(await structureSnapshot(testDb.db, other.workspaceId)).toEqual(theirs);
  });

  it('[core:structure-cross-workspace] the error for a resource from another workspace is the same as for one that does not exist', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace');

    const foreign = await domainErrorOf(core.createFolder(fx.ctx, { spaceId: other.spaceId, name: 'Folder' }, 'same-1'));
    const missing = await domainErrorOf(core.createFolder(fx.ctx, { spaceId: randomUUID(), name: 'Folder' }, 'same-2'));

    expect(foreign).toEqual({ kind: 'not_found', resource: 'space' });
    expect(foreign).toEqual(missing);
  });

  it('[core:structure-cross-workspace] the same key in another workspace is another request: each one creates its own space', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace');

    const mine = await core.createSpace(fx.ctx, { name: 'Shared' }, 'same-key');
    const theirs = await core.createSpace(other.ctx, { name: 'Shared' }, 'same-key');

    expect(theirs.replayed).toBe(false);
    expect(theirs.response.id).not.toBe(mine.response.id);
    const owner = await testDb.pool.query<{ workspace_id: string }>('SELECT workspace_id FROM spaces WHERE id = $1', [theirs.response.id]);
    expect(owner.rows).toEqual([{ workspace_id: other.workspaceId }]);
  });

  it('[core:structure-cross-workspace] an agent from another workspace does not create in the workspace given', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const stranger = await createAgentActor(testDb.db, { workspaceId: other.workspaceId, name: 'Agent from outside' });
    const before = await structureSnapshot(testDb.db, fx.workspaceId);

    const error = await rejectionOf(core.createList({ workspaceId: fx.workspaceId, actorId: stranger.id }, { spaceId: fx.spaceId, name: 'List' }, 'k'));

    expect(error).toMatchObject({ error: { kind: 'forbidden' } });
    expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
  });
});

describe('[core:structure-in-hierarchy] what was created appears in getHierarchy', () => {
  it('[core:structure-in-hierarchy] spaces, folders and lists appear in creation order, with the three statuses and the open-task count', async () => {
    const emptyFx = await createCoreFixture(testDb.db, 'new hierarchy');
      const spaceB = await core.createSpace(emptyFx.ctx, { name: 'Space B' }, 'h-s1');
    const spaceC = await core.createSpace(emptyFx.ctx, { name: 'Space C' }, 'h-s2');
    const folderOne = await core.createFolder(emptyFx.ctx, { spaceId: spaceB.response.id, name: 'Folder 1' }, 'h-f1');
    const folderTwo = await core.createFolder(emptyFx.ctx, { spaceId: spaceB.response.id, name: 'Folder 2' }, 'h-f2');
    const direct1 = await core.createList(emptyFx.ctx, { spaceId: spaceB.response.id, name: 'Direct 1' }, 'h-l1');
    const inFolderOne = await core.createList(emptyFx.ctx, { spaceId: spaceB.response.id, folderId: folderOne.response.id, name: 'In the folder 1' }, 'h-l2');
    const direct2 = await core.createList(emptyFx.ctx, { spaceId: spaceB.response.id, name: 'Direct 2' }, 'h-l3');
    const inFolderTwo = await core.createList(emptyFx.ctx, { spaceId: spaceB.response.id, folderId: folderTwo.response.id, name: 'In the folder 2' }, 'h-l4');
    await createTask(testDb.db, emptyFx.ctx, { listId: inFolderOne.response.id, title: 'Open one' }, 'h-t1');

    const { spaces } = await getHierarchy(testDb.db, emptyFx.ctx);

    expect(spaces.map((space) => space.id)).toEqual([emptyFx.spaceId, spaceB.response.id, spaceC.response.id]);
    const created = spaces[1];
    expect(created?.name).toBe('Space B');
    expect(created?.folders.map((folder) => folder.id)).toEqual([folderOne.response.id, folderTwo.response.id]);
    expect(created?.lists.map((list) => list.id)).toEqual([direct1.response.id, direct2.response.id]);
    expect(created?.folders.map((folder) => folder.lists.map((list) => list.id))).toEqual([[inFolderOne.response.id], [inFolderTwo.response.id]]);
    expect(spaces[2]).toMatchObject({ name: 'Space C', folders: [], lists: [] });
    expect(created?.lists[0]?.statuses.map((status) => [status.name, status.group])).toEqual([
      ['To do', 'not_started'],
      ['In progress', 'active'],
      ['Done', 'closed'],
    ]);
    expect(created?.folders[0]?.lists[0]?.openCount).toBe(1);
    expect(created?.lists[0]?.openCount).toBe(0);
  });
});
