import { folders, lists, spaces } from '@physalis/db';
import {
  addStatus,
  archiveTask,
  createCoreFixture,
  createFolder,
  createList,
  createSpace,
  createTaskViaCore,
  createUserActor,
  createWorkspace,
  deleteTask,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { updateTask } from '../../tasks/index.ts';
import { getHierarchy } from './hierarchy.ts';

let testDb: TestDb;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the hierarchy');
});

const STATUS_NAMES = ['To do', 'In progress', 'Done'];

describe('[core:hierarchy] the workspace hierarchy', () => {
  it('[core:hierarchy] a workspace without spaces returns the empty list', async () => {
    const empty = await createWorkspace(testDb.db, { name: 'Empty' });
    const { actor } = await createUserActor(testDb.db, { workspaceId: empty.id });

    expect(await getHierarchy(testDb.db, { workspaceId: empty.id, actorId: actor.id })).toEqual({ spaces: [] });
  });

  it('[core:hierarchy] space with folder, list in the folder and list directly in the space, with the three default statuses of each list', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Folder A', position: 'a0' });
    const inFolder = await createList(testDb.db, {
      workspaceId: fx.workspaceId,
      spaceId: fx.spaceId,
      folderId: folder.id,
      name: 'Folder list',
    });

    const { spaces: tree } = await getHierarchy(testDb.db, fx.ctx);

    expect(tree).toHaveLength(1);
    const [space] = tree;
    expect(space).toMatchObject({ id: fx.spaceId, name: 'Test space' });
    expect(space?.lists.map((list) => [list.id, list.name, list.openCount])).toEqual([[fx.listId, 'Test list', 0]]);
    expect(space?.folders).toEqual([
      {
        id: folder.id,
        name: 'Folder A',
        folders: [],
        lists: [
          {
            id: inFolder.list.id,
            name: 'Folder list',
            openCount: 0,
            statuses: [
              { id: inFolder.notStarted.id, name: 'To do', color: 'gray', group: 'not_started', isDefault: true },
              { id: inFolder.active.id, name: 'In progress', color: 'blue', group: 'active', isDefault: true },
              { id: inFolder.closed.id, name: 'Done', color: 'green', group: 'closed', isDefault: true },
            ],
            docs: [],
          },
        ],
        docs: [],
      },
    ]);
    expect(space?.lists[0]?.statuses.map((status) => status.name)).toEqual(STATUS_NAMES);
  });

  it('[core:hierarchy] folder without lists, space without folders and list without statuses appear, with empty lists', async () => {
    const emptyFolder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Empty folder' });
    const [bare] = await testDb.db
      .insert(lists)
      .values({ workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'List without status', position: 'a9' })
      .returning({ id: lists.id });
    const emptySpace = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Space empty', position: 'a9' });

    const { spaces: tree } = await getHierarchy(testDb.db, fx.ctx);

    expect(tree.find((space) => space.id === emptySpace.id)).toEqual({ id: emptySpace.id, name: 'Space empty', folders: [], lists: [], docs: [] });
    expect(tree[0]?.folders).toEqual([{ id: emptyFolder.id, name: 'Empty folder', folders: [], lists: [], docs: [] }]);
    expect(tree[0]?.lists.find((list) => list.id === bare?.id)).toEqual({
      id: bare?.id,
      name: 'List without status',
      openCount: 0,
      statuses: [],
      docs: [],
    });
  });

  it('[core:hierarchy] each level comes out by position in byte order and, on a tie, by id', async () => {
    const lowercase = fx.spaceId;
    const uppercase = (await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Uppercase', position: 'B0' })).id;
    const tieFirst = (await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Tie 1', position: 'a5' })).id;
    const tieSecond = (await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Tie 2', position: 'a5' })).id;
    const folderLate = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: lowercase, name: 'Late Folder', position: 'b0' });
    const folderEarly = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: lowercase, name: 'Early Folder', position: 'Z9' });
    const listLate = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: lowercase, folderId: folderLate.id, name: 'L2', position: 'a1' });
    const listEarly = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: lowercase, folderId: folderLate.id, name: 'L1', position: 'a05' });
    const looseUpper = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: lowercase, name: 'Loose uppercase', position: 'A0' });

    const { spaces: tree } = await getHierarchy(testDb.db, fx.ctx);

    expect(tree.map((space) => space.id)).toEqual([uppercase, lowercase, tieFirst, tieSecond]);
    const mainSpace = tree.find((space) => space.id === lowercase);
    expect(mainSpace?.folders.map((folder) => folder.id)).toEqual([folderEarly.id, folderLate.id]);
    expect(mainSpace?.folders[1]?.lists.map((list) => list.id)).toEqual([listEarly.list.id, listLate.list.id]);
    expect(mainSpace?.lists.map((list) => list.id)).toEqual([looseUpper.list.id, fx.listId]);
  });

  it('[core:hierarchy] the statuses come out by group (not_started, active, closed), then by position and id', async () => {
    const early = await addStatus(testDb.db, { workspaceId: fx.workspaceId, listId: fx.listId, group: 'closed', position: 'a0', name: 'Canceled' });
    const tieA = await addStatus(testDb.db, { workspaceId: fx.workspaceId, listId: fx.listId, group: 'active', position: 'a1', name: 'Review A' });
    const tieB = await addStatus(testDb.db, { workspaceId: fx.workspaceId, listId: fx.listId, group: 'active', position: 'a1', name: 'Review B' });
    const first = await addStatus(testDb.db, { workspaceId: fx.workspaceId, listId: fx.listId, group: 'not_started', position: 'B9', name: 'Idea' });

    const { spaces: tree } = await getHierarchy(testDb.db, fx.ctx);

    const statuses = tree[0]?.lists[0]?.statuses ?? [];
    expect(statuses.map((status) => status.name)).toEqual([
      'Idea',
      'To do',
      'In progress',
      'Review A',
      'Review B',
      'Canceled',
      'Done',
    ]);
    expect(statuses.map((status) => status.group)).toEqual(['not_started', 'not_started', 'active', 'active', 'active', 'closed', 'closed']);
    const ids = statuses.map((status) => status.id);
    expect(ids.slice(0, 1)).toEqual([first.id]);
    expect(ids.slice(3, 6)).toEqual([tieA.id, tieB.id, early.id]);
  });

  it('[core:hierarchy] openCount counts only top-level tasks outside the closed group, without archived nor deleted ones', async () => {
    const second = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Second', position: 'a1' });
    const open = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Open one' });
    await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'In progress', statusId: fx.statusIds.active });
    const toClose = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Going to close' });
    await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Subtask', parentTaskId: open.id });
    const archived = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Archived one' });
    const deleted = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Deleted one' });
    await createTaskViaCore(testDb.db, { ...fx.ctx, listId: second.list.id, title: 'From the second' });
    await updateTask(testDb.db, fx.ctx, { taskId: toClose.id, expectedRevision: 1, changes: { statusId: fx.statusIds.closed } }, 'close-1');
    await archiveTask(testDb.db, archived.id);
    await deleteTask(testDb.db, deleted.id);

    const { spaces: tree } = await getHierarchy(testDb.db, fx.ctx);

    const counts = Object.fromEntries((tree[0]?.lists ?? []).map((list) => [list.name, list.openCount]));
    expect(counts).toEqual({ 'Test list': 2, Second: 1 });
  });

  it('[core:hierarchy] does not show spaces, folders, lists nor counts from another workspace', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    await createFolder(testDb.db, { workspaceId: other.workspaceId, spaceId: other.spaceId, name: "The other's folder" });
    await createTaskViaCore(testDb.db, { ...other.ctx, listId: other.listId, title: 'Of the other one' });

    const mine = await getHierarchy(testDb.db, fx.ctx);
    const theirs = await getHierarchy(testDb.db, other.ctx);

    expect(mine.spaces.map((space) => space.id)).toEqual([fx.spaceId]);
    expect(mine.spaces[0]?.folders).toEqual([]);
    expect(mine.spaces[0]?.lists[0]?.openCount).toBe(0);
    expect(theirs.spaces.map((space) => space.id)).toEqual([other.spaceId]);
    expect(theirs.spaces[0]?.folders).toHaveLength(1);
    expect(theirs.spaces[0]?.lists[0]?.openCount).toBe(1);
    expect(await testDb.db.select({ id: spaces.id }).from(spaces).where(eq(spaces.workspaceId, other.workspaceId))).toHaveLength(1);
    expect(await testDb.db.select({ id: folders.id }).from(folders).where(eq(folders.workspaceId, other.workspaceId))).toHaveLength(1);
  });
});
