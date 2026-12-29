import { FolderId, ListId, SpaceId, type FindTasksOutput } from '@physalis/contracts';
import { lists, spaces } from '@physalis/db';
import { archiveTask, createCoreFixture, createFolder, createList, createSpace, createTaskViaCore, deleteTask, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findTasks } from './find-tasks.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import type { ReadScope } from '../../../shared/domain/index.ts';

let testDb: TestDb;
let fx: CoreFixture;
let other: CoreFixture;
const ids = { projects: '', backlog: '', research: '', readings: '', inbox: '', personal: '', journal: '', otherSpace: '', misc: '', archivedList: '' };
const refs: Record<string, string> = {};

async function create(title: string, listId: string, dueDate: string): Promise<string> {
  const created = await createTaskViaCore(testDb.db, { ...fx.ctx, listId, title, dueDate });
  refs[title] = created.ref;
  return created.id;
}

beforeAll(async () => {
  testDb = await openTestDb();
  const { db } = testDb;
  fx = await createCoreFixture(db, 'Workspace of find_tasks with scope');
  other = await createCoreFixture(db, 'Another workspace');
  const workspaceId = fx.workspaceId;
  ids.projects = (await createFolder(db, { workspaceId, spaceId: fx.spaceId, name: 'Projects' })).id;
  ids.backlog = (await createList(db, { workspaceId, spaceId: fx.spaceId, folderId: ids.projects, name: 'Backlog' })).list.id;
  ids.archivedList = (await createList(db, { workspaceId, spaceId: fx.spaceId, folderId: ids.projects, name: 'Archived list', position: 'a1' })).list.id;
  ids.research = (await createFolder(db, { workspaceId, spaceId: fx.spaceId, name: 'Research' })).id;
  ids.readings = (await createList(db, { workspaceId, spaceId: fx.spaceId, folderId: ids.research, name: 'Readings' })).list.id;
  ids.inbox = (await createList(db, { workspaceId, spaceId: fx.spaceId, name: 'Inbox', position: 'a2' })).list.id;
  ids.personal = (await createSpace(db, { workspaceId, name: 'Personal', position: 'a1' })).id;
  ids.journal = (await createList(db, { workspaceId, spaceId: ids.personal, name: 'Records' })).list.id;
  ids.otherSpace = (await createSpace(db, { workspaceId, name: 'Another', position: 'a2' })).id;
  ids.misc = (await createList(db, { workspaceId, spaceId: ids.otherSpace, name: 'Miscellaneous' })).list.id;

  await create('v1', ids.backlog, '2026-11-21');
  await create('i1 default', fx.listId, '2026-11-22');
  await create('v2', ids.backlog, '2026-11-23');
  await create('i2 inbox', ids.inbox, '2026-11-24');
  await create('v3', ids.backlog, '2026-11-25');
  await create('i3 readings', ids.readings, '2026-11-26');
  await create('i4 other', ids.misc, '2026-11-27');
  await create('s1 so local', ids.journal, '2026-11-20');
  await create('a1 list archived', ids.archivedList, '2026-11-22');
  await archiveTask(db, await create('x1 archived', ids.backlog, '2026-11-22'));
  await deleteTask(db, await create('x2 deleted', ids.backlog, '2026-11-24'));
  await createTaskViaCore(db, { ...other.ctx, listId: other.listId, title: 'w1 from other workspace', dueDate: '2026-11-22' });
  await db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, ids.archivedList));
  await db.update(spaces).set({ aiPolicy: 'local_only' }).where(eq(spaces.id, ids.personal));
});

afterAll(async () => {
  await testDb.dispose();
});

type Place = ReadScope['roots'][number];

const everything = (root: Place, hideLocalOnly = true): ReadScope => ({ roots: [root], hideLocalOnly });
const spaceRoot = (id: string): Place => ({ kind: 'space', id: SpaceId.parse(id) });
const folderRoot = (id: string): Place => ({ kind: 'folder', id: FolderId.parse(id) });
const listRoot = (id: string): Place => ({ kind: 'list', id: ListId.parse(id) });
const refsOf = (page: FindTasksOutput): string[] => page.items.map((item) => item.ref);
const refsFor = (...titles: string[]): string[] => titles.map((title) => refs[title] ?? '?');
const find = (scope: ReadScope, input: Record<string, unknown> = {}): Promise<FindTasksOutput> => findTasks(testDb.db, fx.ctx, { today: '2026-11-23', limit: 100, ...input }, scope);

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused');
}

const notFoundList = { kind: 'not_found', resource: 'list' };

describe('[core:find-tasks-scope] the pages are never short because of the invisible tasks', () => {
  it('[core:find-tasks-scope] with 3 visible tasks and invisible ones in between, limit 2 gives 2 and then 1, with the visible total on both', async () => {
    const scope = everything(folderRoot(ids.projects));

    const first = await find(scope, { limit: 2 });
    const second = await find(scope, { limit: 2, cursor: first.nextCursor });

    expect(refsOf(first)).toEqual(refsFor('v1', 'v2'));
    expect(first.total).toBe(3);
    expect(first.nextCursor).not.toBeNull();
    expect(refsOf(second)).toEqual(refsFor('v3'));
    expect(second.total).toBe(3);
    expect(second.nextCursor).toBeNull();
  });

  it('[core:find-tasks-scope] limit 1 walks the three visible tasks one by one and the workspace ones in sevens, never repeating or skipping', async () => {
    const walk = async (scope: ReadScope, limit: number): Promise<string[][]> => {
      const total = (await find(scope)).total;
      const pages: string[][] = [];
      let cursor: string | null = null;
      do {
        const page: FindTasksOutput = await find(scope, { limit, cursor });
        expect(page.total).toBe(total);
        pages.push(refsOf(page));
        cursor = page.nextCursor;
      } while (cursor !== null && pages.length < 20);
      return pages;
    };

    expect(await walk(everything(folderRoot(ids.projects)), 1)).toEqual([refsFor('v1'), refsFor('v2'), refsFor('v3')]);
    expect(await walk(everything({ kind: 'workspace' }), 3)).toEqual([
      refsFor('v1', 'i1 default', 'v2'),
      refsFor('i2 inbox', 'v3', 'i3 readings'),
      refsFor('i4 other'),
    ]);
  });
});

describe('[core:find-tasks-scope] the token root and the "Local only" space', () => {
  it('[core:find-tasks-scope] workspace root: everything but the "Local only" space and the archived list, archived and deleted tasks and other workspaces', async () => {
    const page = await find(everything({ kind: 'workspace' }));

    expect(refsOf(page)).toEqual(refsFor('v1', 'i1 default', 'v2', 'i2 inbox', 'v3', 'i3 readings', 'i4 other'));
    expect(page.total).toBe(7);
  });

  it('[core:find-tasks-scope] not hiding "Local only", its tasks come back (the archived list stays out)', async () => {
    const page = await find(everything({ kind: 'workspace' }, false));

    expect(refsOf(page)).toEqual(refsFor('s1 so local', 'v1', 'i1 default', 'v2', 'i2 inbox', 'v3', 'i3 readings', 'i4 other'));
    expect(page.total).toBe(8);
  });

  it('[core:find-tasks-scope] space root: the lists of the space, in folders or not, and nothing from other spaces', async () => {
    const page = await find(everything(spaceRoot(fx.spaceId)));

    expect(refsOf(page)).toEqual(refsFor('v1', 'i1 default', 'v2', 'i2 inbox', 'v3', 'i3 readings'));
    expect(page.total).toBe(6);
    expect(refsOf(await find(everything(spaceRoot(ids.otherSpace))))).toEqual(refsFor('i4 other'));
  });

  it('[core:find-tasks-scope] folder root: the lists of the folder only', async () => {
    expect(refsOf(await find(everything(folderRoot(ids.research))))).toEqual(refsFor('i3 readings'));
  });

  it('[core:find-tasks-scope] list root: that list only; the archived list and a list that is not there give nothing', async () => {
    const page = await find(everything(listRoot(ids.backlog)));

    expect(refsOf(page)).toEqual(refsFor('v1', 'v2', 'v3'));
    expect(page.total).toBe(3);
    expect(refsOf(await find(everything(listRoot(ids.archivedList))))).toEqual([]);
    expect(refsOf(await find(everything(listRoot(randomUUID()))))).toEqual([]);
  });

  it('[core:find-tasks-scope] the "Local only" space hides its tasks under a root that points straight at it, and a root of its own gives nothing', async () => {
    expect(refsOf(await find(everything(spaceRoot(ids.personal))))).toEqual([]);
    expect(refsOf(await find(everything(listRoot(ids.journal))))).toEqual([]);
    expect(refsOf(await find(everything(spaceRoot(ids.personal), false)))).toEqual(refsFor('s1 so local'));
  });

  it('[core:find-tasks-scope] the path of each task is the one of its list, and no name from outside the scope shows in a page', async () => {
    const page = await find(everything(folderRoot(ids.projects)));

    expect(page.items.map((item) => item.listPath.split(' › ').slice(1).join(' › '))).toEqual(['Projects › Backlog', 'Projects › Backlog', 'Projects › Backlog']);
    const text = JSON.stringify(page);
    for (const hidden of ['Research', 'Readings', 'Personal', 'Records', 'Miscellaneous', 'Inbox', 'Archived list', 'i1 default', 'i2 inbox', 'i3 readings', 'i4 other', 's1 so local', 'a1 list archived']) {
      expect(text, hidden).not.toContain(hidden);
    }
    const whole = JSON.stringify(await find(everything({ kind: 'workspace' })));
    for (const hidden of ['Personal', 'Records', 'Archived list', 's1 so local', 'a1 list archived', 'x1 archived', 'x2 deleted', 'w1 from other workspace']) expect(whole, hidden).not.toContain(hidden);
  });
});

describe('[core:find-tasks-scope] a list asked for outside the scope is not_found, never ignored', () => {
  it('[core:find-tasks-scope] under a space root: a list of another space, a "Local only" list, the archived list, a missing one and one of another workspace', async () => {
    const scope = everything(spaceRoot(fx.spaceId));

    for (const listId of [ids.misc, ids.journal, ids.archivedList, randomUUID(), other.listId]) {
      expect(await failureOf(find(scope, { listIds: [listId] })), listId).toEqual(notFoundList);
    }
  });

  it('[core:find-tasks-scope] one list out of several is enough to refuse the whole query', async () => {
    expect(await failureOf(find(everything(folderRoot(ids.projects)), { listIds: [ids.backlog, ids.readings] }))).toEqual(notFoundList);
    expect(await failureOf(find(everything(listRoot(ids.backlog)), { listIds: [ids.backlog, fx.listId] }))).toEqual(notFoundList);
  });

  it('[core:find-tasks-scope] the lists of the scope are filtered by, and a "Local only" list only when the reader does not hide it', async () => {
    const workspace = everything({ kind: 'workspace' });

    expect(refsOf(await find(workspace, { listIds: [ids.backlog, ids.readings] }))).toEqual(refsFor('v1', 'v2', 'v3', 'i3 readings'));
    expect(refsOf(await find(everything(spaceRoot(fx.spaceId)), { listIds: [ids.readings, ids.backlog, ids.backlog] }))).toEqual(refsFor('v1', 'v2', 'v3', 'i3 readings'));
    expect(await failureOf(find(workspace, { listIds: [ids.journal] }))).toEqual(notFoundList);
    expect(refsOf(await find(everything({ kind: 'workspace' }, false), { listIds: [ids.journal] }))).toEqual(refsFor('s1 so local'));
  });
});
