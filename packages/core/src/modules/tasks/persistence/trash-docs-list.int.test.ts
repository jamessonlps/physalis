import type { ListTrashOutput } from '@physalis/contracts';
import { createCoreFixture, createTaskViaCore, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

const key = () => `trash-docs-${randomUUID()}`;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Mixed workspace from Trash');
});

async function age(days: number, id: string): Promise<void> {
  await testDb.pool.query(`UPDATE items SET deleted_at = now() - ($1 || ' days')::interval WHERE id = $2`, [String(days), id]);
}

const labelOf = (item: ListTrashOutput['items'][number]) => (item.kind === 'task' ? item.task.title : item.doc.title);

describe('[core:doc-trash-list] the trash lists tasks and docs together', () => {
  it('[core:doc-trash-list] tasks and docs mixed by the deletion instant, paged across the two kinds, with the total of both and the days left of each', async () => {
    const task = (title: string) => createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title });
    const doc = async (title: string) => (await core.createDoc(fx.ctx, { title, location: { kind: 'space', id: fx.spaceId } }, key())).response;
    const oldTask = await task('Old task');
    const oldDoc = await doc('Old doc');
    const newTask = await task('New task');
    const newDoc = await doc('New doc');
    for (const item of [oldTask, newTask]) await core.deleteTask(fx.ctx, item.id, { expectedRevision: 1 }, key());
    for (const item of [oldDoc, newDoc]) await core.deleteDoc(fx.ctx, item.id, key());
    await age(25, oldTask.id);
    await age(20, oldDoc.id);
    await age(2, newTask.id);
    await age(1, newDoc.id);

    const first = await core.listTrash(fx.ctx, { limit: 3 });
    expect(first.total).toBe(4);
    expect(first.items.map(labelOf)).toEqual(['New doc', 'New task', 'Old doc']);
    expect(first.items.map((item) => [item.kind, item.daysLeft])).toEqual([
      ['doc', 29],
      ['task', 28],
      ['doc', 10],
    ]);
    const docEntry = first.items[0];
    expect(docEntry).toMatchObject({
      kind: 'doc',
      doc: { id: newDoc.id, ref: newDoc.ref, title: 'New doc' },
      deletedByActorId: fx.actorId,
      origin: { location: { kind: 'space', id: fx.spaceId }, folderName: null, listName: null, available: true },
      archived: false,
    });
    expect(docEntry?.purgeAt).toBe(new Date(new Date(docEntry?.deletedAt ?? '').getTime() + 30 * 86_400_000).toISOString());
    expect(first.nextCursor).not.toBeNull();

    const second = await core.listTrash(fx.ctx, { limit: 3, cursor: first.nextCursor });
    expect(second.items.map(labelOf)).toEqual(['Old task']);
    expect(second.total).toBe(4);
    expect(second.nextCursor).toBeNull();

    await age(31, oldDoc.id);
    const after = await core.listTrash(fx.ctx, {});
    expect(after.items.map(labelOf)).toEqual(['New doc', 'New task', 'Old task']);
    expect(after.total).toBe(3);
  });

  it('[core:doc-trash-list] the doc says where it came from (space, folder and list by their names), whether its location is available and whether it was archived', async () => {
    const folder = (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Folder of the docs' }, key())).response;
    const list = (await core.createList(fx.ctx, { spaceId: fx.spaceId, folderId: folder.id, name: 'List of the docs' }, key())).response;
    const inFolder = (await core.createDoc(fx.ctx, { title: 'In the folder', location: { kind: 'folder', id: folder.id } }, key())).response;
    const inList = (await core.createDoc(fx.ctx, { title: 'In the list', location: { kind: 'list', id: list.id } }, key())).response;
    const archived = (await core.createDoc(fx.ctx, { title: 'Archived before', location: { kind: 'space', id: fx.spaceId } }, key())).response;
    await core.archiveDoc(fx.ctx, archived.id, key());
    for (const item of [inFolder, inList, archived]) await core.deleteDoc(fx.ctx, item.id, key());
    await testDb.pool.query('UPDATE lists SET archived_at = now() WHERE id = $1', [list.id]);
    const spaceName = (await core.getHierarchy(fx.ctx)).spaces.find((space) => space.id === fx.spaceId)?.name;

    const page = await core.listTrash(fx.ctx, {});
    const byTitle = Object.fromEntries(page.items.flatMap((item) => (item.kind === 'doc' ? [[item.doc.title, item]] : [])));

    expect(byTitle['In the folder']).toMatchObject({ origin: { location: { kind: 'folder', id: folder.id }, spaceName, folderName: 'Folder of the docs', listName: null, available: true }, archived: false });
    expect(byTitle['In the list']).toMatchObject({ origin: { location: { kind: 'list', id: list.id }, spaceName, folderName: 'Folder of the docs', listName: 'List of the docs', available: false } });
    expect(byTitle['Archived before']).toMatchObject({ origin: { available: true }, archived: true });
    expect(page.total).toBe(3);
  });
});
