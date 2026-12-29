import { createCoreFixture, createFakeEmbeddingPort, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { createJobQueue, QUEUE_SCHEMA, type JobQueue } from '../../../queue/index.ts';
import { indexItem } from '../../brain/index.ts';

let testDb: TestDb;
let boss: PgBoss;
let jobs: JobQueue;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  boss = new PgBoss({ connectionString: testDb.connectionString, schema: QUEUE_SCHEMA, migrate: false, supervise: false, schedule: false, registerInstance: false, max: 3 });
  boss.on('error', () => undefined);
  await boss.start();
  jobs = createJobQueue(boss);
  core = createCore(testDb.db, { jobQueue: jobs, indexDebounceSeconds: 0 });
});

afterAll(async () => {
  await boss.stop({ graceful: false, close: true });
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the reindexing');
  await clearJobs();
});

const key = () => randomUUID();

async function clearJobs() {
  await testDb.pool.query(`DELETE FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed'`);
}

async function queued(): Promise<string[]> {
  const result = await testDb.pool.query<{ key: string }>(`SELECT singleton_key AS key FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed' AND state = 'created'`);
  return result.rows.map((row) => row.key).sort();
}

const sorted = (ids: readonly string[]) => [...ids].sort();

async function folderIn(spaceId: string, parentFolderId: string | null, name: string, target: ApiCore = core) {
  return (await target.createFolder(fx.ctx, { spaceId, parentFolderId, name }, key())).response.id;
}

async function listIn(spaceId: string, folderId: string | null, name: string) {
  return (await core.createList(fx.ctx, { spaceId, folderId, name }, key())).response.id;
}

async function taskIn(listId: string, title: string) {
  return (await core.createTask(fx.ctx, { listId, title }, key())).response;
}

async function listWithContent(spaceId: string, folderId: string | null, name: string) {
  const list = await listIn(spaceId, folderId, name);
  const live = await taskIn(list, `Live from \${name} ${name}`);
  const archived = await taskIn(list, `Archived one from \${name} ${name}`);
  await core.archiveTasks(fx.ctx, { tasks: [{ taskId: archived.id, expectedRevision: archived.revision }] }, key());
  const trashed = await taskIn(list, `In Trash from \${name} ${name}`);
  await core.deleteTask(fx.ctx, trashed.id, { expectedRevision: trashed.revision }, key());
  const doc = (await core.createDoc(fx.ctx, { title: `Doc from \${name} ${name}`, location: { kind: 'list', id: list } }, key())).response;
  return { list, live: live.id, doc: doc.id };
}

describe('[core:move-reindexes-items] the move enqueues what depends on the place', () => {
  it('[core:move-reindexes-items] a list: its live tasks; its docs only when the space changes', async () => {
    const other = (await core.createSpace(fx.ctx, { name: 'Another' }, key())).response.id;
    const folder = await folderIn(fx.spaceId, null, 'Folder');
    const content = await listWithContent(fx.spaceId, null, 'List');
    await clearJobs();

    await core.moveList(fx.ctx, content.list, { spaceId: fx.spaceId, folderId: folder, beforeListId: null, afterListId: null }, key());
    expect(await queued()).toEqual([content.live]);
    await clearJobs();
    await core.moveList(fx.ctx, content.list, { spaceId: other, folderId: null, beforeListId: null, afterListId: null }, key());
    expect(await queued()).toEqual(sorted([content.live, content.doc]));
  });

  it('[core:move-reindexes-items] a folder: the live tasks of the subtree; its docs (of the folders and of the lists) only when the space changes', async () => {
    const other = (await core.createSpace(fx.ctx, { name: 'Another' }, key())).response.id;
    const target = await folderIn(fx.spaceId, null, 'Destination');
    const top = await folderIn(fx.spaceId, null, 'Top');
    const sub = await folderIn(fx.spaceId, top, 'Sub');
    const inTop = await listWithContent(fx.spaceId, top, 'At the top');
    const inSub = await listWithContent(fx.spaceId, sub, 'In sub');
    const folderDoc = (await core.createDoc(fx.ctx, { title: 'Doc from sub', location: { kind: 'folder', id: sub } }, key())).response.id;
    const outside = await listWithContent(fx.spaceId, target, 'Outside');
    await clearJobs();

    await core.moveFolder(fx.ctx, top, { spaceId: fx.spaceId, parentFolderId: target, beforeFolderId: null, afterFolderId: null }, key());
    expect(await queued()).toEqual(sorted([inTop.live, inSub.live]));
    await clearJobs();
    await core.moveFolder(fx.ctx, top, { spaceId: other, parentFolderId: null, beforeFolderId: null, afterFolderId: null }, key());
    expect(await queued()).toEqual(sorted([inTop.live, inSub.live, inTop.doc, inSub.doc, folderDoc]));
    expect(await queued()).not.toContain(outside.live);
  });

  it('[core:move-reindexes-items] a doc: nothing inside the space, itself across spaces', async () => {
    const other = (await core.createSpace(fx.ctx, { name: 'Another' }, key())).response.id;
    const folder = await folderIn(fx.spaceId, null, 'Folder');
    const doc = (await core.createDoc(fx.ctx, { title: 'Doc', location: { kind: 'space', id: fx.spaceId } }, key())).response;
    await clearJobs();
    await core.moveDoc(fx.ctx, doc.id, { location: { kind: 'folder', id: folder }, beforeDocId: null, afterDocId: null }, key());
    expect(await queued()).toEqual([]);
    await core.moveDoc(fx.ctx, doc.id, { location: { kind: 'space', id: other }, beforeDocId: null, afterDocId: null }, key());
    expect(await queued()).toEqual([doc.id]);
  });

  it('[core:move-reindexes-items] a list with 200 tasks enqueues the 200', async () => {
    const folder = await folderIn(fx.spaceId, null, 'Folder');
    const list = await listIn(fx.spaceId, null, 'Big List');
    const ids: string[] = [];
    for (let index = 0; index < 200; index += 1) ids.push((await taskIn(list, `Task ${String(index)}`)).id);
    await clearJobs();
    await core.moveList(fx.ctx, list, { spaceId: fx.spaceId, folderId: folder, beforeListId: null, afterListId: null }, key());
    expect(await queued()).toEqual(sorted(ids));
  });

  it('[core:move-reindexes-items] a failing queue does not undo the move', async () => {
    const failing: JobQueue = {
      enqueueInTransaction: async (tx) => {
        await tx.execute(sql`select 1 / 0`);
        return null;
      },
    };
    const failingCore = createCore(testDb.db, { jobQueue: failing, indexDebounceSeconds: 0 });
    const folder = await folderIn(fx.spaceId, null, 'Folder');
    const content = await listWithContent(fx.spaceId, null, 'List');
    await clearJobs();
    await failingCore.moveList(fx.ctx, content.list, { spaceId: fx.spaceId, folderId: folder, beforeListId: null, afterListId: null }, key());
    await failingCore.moveFolder(fx.ctx, folder, { spaceId: (await core.createSpace(fx.ctx, { name: 'Another' }, key())).response.id, parentFolderId: null, beforeFolderId: null, afterFolderId: null }, key());
    const moved = await testDb.pool.query<{ folder_id: string }>('SELECT folder_id FROM lists WHERE id = $1', [content.list]);
    expect(moved.rows).toEqual([{ folder_id: folder }]);
    expect(await queued()).toEqual([]);
  });

  it('[core:move-reindexes-items] after the move, indexing the task gives the new path in the header, and the doc the new space in its metadata', async () => {
    const other = (await core.createSpace(fx.ctx, { name: 'Brand new space' }, key())).response.id;
    const folder = await folderIn(other, null, 'new Folder');
    const content = await listWithContent(fx.spaceId, null, 'Traveling List');
    const port = createFakeEmbeddingPort({ local: null });
    expect(await indexItem(testDb.db, fx.workspaceId, content.live, { embedding: port })).toBe('published');
    expect(await indexItem(testDb.db, fx.workspaceId, content.doc, { embedding: port })).toBe('published');

    await core.moveList(fx.ctx, content.list, { spaceId: other, folderId: folder, beforeListId: null, afterListId: null }, key());
    expect(await indexItem(testDb.db, fx.workspaceId, content.live, { embedding: port })).toBe('published');
    expect(await indexItem(testDb.db, fx.workspaceId, content.doc, { embedding: port })).toBe('published');

    const task = await testDb.pool.query<{ text: string }>('SELECT text FROM chunks WHERE workspace_id = $1 AND item_id = $2', [fx.workspaceId, content.live]);
    expect(task.rows.some((row) => row.text.includes('Brand new space › new Folder › Traveling List'))).toBe(true);
    const doc = await testDb.pool.query<{ space_id: string }>(`SELECT metadata->>'spaceId' AS space_id FROM chunks WHERE workspace_id = $1 AND item_id = $2`, [fx.workspaceId, content.doc]);
    expect(doc.rows.length).toBeGreaterThan(0);
    for (const row of doc.rows) expect(row.space_id).toBe(other);
  });
});

describe('[core:rename-reindexes-items] the rename enqueues the live tasks below, never the docs', () => {
  it('[core:rename-reindexes-items] space, folder and list; the same name enqueues nothing', async () => {
    const folder = await folderIn(fx.spaceId, null, 'Folder');
    const inFolder = await listWithContent(fx.spaceId, folder, 'In the folder');
    const direct = await listWithContent(fx.spaceId, null, 'Direct');
    const fixtureTask = await taskIn(fx.listId, 'In the list of the fixture');
    await clearJobs();

    await core.renameList(fx.ctx, inFolder.list, { name: 'In the folder' }, key());
    await core.renameFolder(fx.ctx, folder, { name: 'Folder' }, key());
    expect(await queued()).toEqual([]);

    await core.renameList(fx.ctx, inFolder.list, { name: 'Renamed one' }, key());
    expect(await queued()).toEqual([inFolder.live]);
    await clearJobs();
    await core.renameFolder(fx.ctx, folder, { name: 'Folder renamed' }, key());
    expect(await queued()).toEqual([inFolder.live]);
    await clearJobs();
    await core.renameSpace(fx.ctx, fx.spaceId, { name: 'Space renamed' }, key());
    expect(await queued()).toEqual(sorted([inFolder.live, direct.live, fixtureTask.id]));

    const port = createFakeEmbeddingPort({ local: null });
    expect(await indexItem(testDb.db, fx.workspaceId, inFolder.live, { embedding: port })).toBe('published');
    const texts = await testDb.pool.query<{ text: string }>('SELECT text FROM chunks WHERE workspace_id = $1 AND item_id = $2', [fx.workspaceId, inFolder.live]);
    expect(texts.rows.some((row) => row.text.includes('Space renamed › Folder renamed › Renamed one'))).toBe(true);
  });
});
