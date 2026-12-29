import { DocLocation, ViewOptions, type AiPolicy, type DomainError } from '@physalis/contracts';
import { createCoreFixture, grantAgentSession, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import type { QueryResultRow } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { getHierarchy } from './hierarchy.ts';

const anyPosition: unknown = expect.any(String);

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
  fx = await createCoreFixture(testDb.db, 'Move workspace');
});

const key = () => randomUUID();

async function domainErrorOf(promise: Promise<unknown>): Promise<DomainError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

const issue = (path: string, code: string) => ({ kind: 'validation', issues: [{ path: [path], code }] });
const order = { kind: 'conflict', reason: 'order' };

async function space(name: string, aiPolicy: AiPolicy = 'allowed'): Promise<string> {
  const id = (await core.createSpace(fx.ctx, { name }, key())).response.id;
  if (aiPolicy !== 'allowed') await core.setSpaceAiPolicy(fx.ctx, id, { aiPolicy }, key());
  return id;
}

async function folderIn(spaceId: string, parentFolderId: string | null, name: string): Promise<string> {
  return (await core.createFolder(fx.ctx, { spaceId, parentFolderId, name }, key())).response.id;
}

async function listIn(spaceId: string, folderId: string | null, name: string): Promise<string> {
  return (await core.createList(fx.ctx, { spaceId, folderId, name }, key())).response.id;
}

async function docIn(location: DocLocation, title: string) {
  return (await core.createDoc(fx.ctx, { title, location }, key())).response;
}

const at = (kind: DocLocation['kind'], id: string): DocLocation => DocLocation.parse({ kind, id });

async function rows<T extends QueryResultRow = QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> {
  return (await testDb.pool.query<T>(text, values)).rows;
}

async function folderRow(id: string) {
  const [row] = await rows<{ space_id: string; parent_folder_id: string | null; path_ids: string[]; position: string }>(
    'SELECT space_id, parent_folder_id, path_ids::text[] AS path_ids, position FROM folders WHERE id = $1',
    [id],
  );
  return row;
}

async function listRow(id: string) {
  const [row] = await rows<{ space_id: string; folder_id: string | null; position: string }>('SELECT space_id, folder_id, position FROM lists WHERE id = $1', [id]);
  return row;
}

async function docRow(id: string) {
  const [row] = await rows<{ space_id: string | null; folder_id: string | null; list_id: string | null; position: string; revision: number; updated_at: Date; projection_revision: number }>(
    'SELECT d.space_id, d.folder_id, d.list_id, d.position, i.revision, i.updated_at, d.projection_revision FROM docs d JOIN items i ON i.id = d.item_id WHERE d.item_id = $1',
    [id],
  );
  return row;
}

async function orderOf(table: 'spaces' | 'folders' | 'lists', where: string, values: unknown[]): Promise<string[]> {
  return (await rows<{ id: string }>(`SELECT id FROM ${table} WHERE workspace_id = $1 AND ${where} ORDER BY position, id`, [fx.workspaceId, ...values])).map((row) => row.id);
}

async function docOrder(column: 'space_id' | 'folder_id' | 'list_id', placeId: string): Promise<string[]> {
  return (await rows<{ id: string }>(`SELECT item_id AS id FROM docs WHERE workspace_id = $1 AND ${column} = $2 ORDER BY position, item_id`, [fx.workspaceId, placeId])).map((row) => row.id);
}

async function moveActivity() {
  return rows<{ operation: string; item_id: string | null; before: Record<string, unknown>; after: Record<string, unknown>; revision: number | null; session_id: string | null }>(
    `SELECT operation, item_id, before, after, revision, session_id FROM activity WHERE workspace_id = $1 AND operation IN ('move_folder', 'move_list', 'move_doc', 'reorder_space') ORDER BY created_at, id`,
    [fx.workspaceId],
  );
}

async function fingerprint() {
  const [counts] = await rows<{ activity: number; keys: number; jobs: number }>(
    `SELECT (SELECT count(*)::int FROM activity WHERE workspace_id = $1) AS activity,
            (SELECT count(*)::int FROM idempotency_keys WHERE workspace_id = $1) AS keys,
            (SELECT count(*)::int FROM pgboss.job) AS jobs`,
    [fx.workspaceId],
  );
  return {
    counts,
    spaces: await rows('SELECT id, position FROM spaces WHERE workspace_id = $1 ORDER BY id', [fx.workspaceId]),
    folders: await rows('SELECT id, space_id, parent_folder_id, path_ids::text[] AS path_ids, position FROM folders WHERE workspace_id = $1 ORDER BY id', [fx.workspaceId]),
    lists: await rows('SELECT id, space_id, folder_id, position FROM lists WHERE workspace_id = $1 ORDER BY id', [fx.workspaceId]),
    docs: await rows('SELECT item_id, space_id, folder_id, list_id, position FROM docs WHERE workspace_id = $1 ORDER BY item_id', [fx.workspaceId]),
  };
}

async function expectRefusals(cases: readonly (readonly [() => Promise<unknown>, unknown])[]) {
  const before = await fingerprint();
  for (const [attempt, expected] of cases) expect(await domainErrorOf(attempt())).toEqual(expected);
  expect(await fingerprint()).toEqual(before);
}

const toFolder = (spaceId: string, parentFolderId: string | null, extra: Partial<{ beforeFolderId: string | null; afterFolderId: string | null; aiPolicyChange: { from: AiPolicy; to: AiPolicy } | null }> = {}) => ({
  spaceId,
  parentFolderId,
  beforeFolderId: null,
  afterFolderId: null,
  ...extra,
});
const toList = (spaceId: string, folderId: string | null, extra: Partial<{ beforeListId: string | null; afterListId: string | null; aiPolicyChange: { from: AiPolicy; to: AiPolicy } | null }> = {}) => ({
  spaceId,
  folderId,
  beforeListId: null,
  afterListId: null,
  ...extra,
});
const toDoc = (location: DocLocation, extra: Partial<{ beforeDocId: string | null; afterDocId: string | null; aiPolicyChange: { from: AiPolicy; to: AiPolicy } | null }> = {}) => ({
  location,
  beforeDocId: null,
  afterDocId: null,
  ...extra,
});

async function tree() {
  const clients = await folderIn(fx.spaceId, null, 'Clients');
  const actives = await folderIn(fx.spaceId, clients, 'Active');
  const acme = await folderIn(fx.spaceId, actives, 'Acme');
  const irma = await folderIn(fx.spaceId, null, 'Sibling');
  const deliveries = await listIn(fx.spaceId, acme, 'Deliveries');
  const prospecting = await listIn(fx.spaceId, clients, 'Prospecting');
  const docActives = await docIn(at('folder', actives), 'Doc from Active');
  const docDeliveries = await docIn(at('list', deliveries), 'Doc from Deliveries');
  return { clients, actives, acme, irma, deliveries, prospecting, docActives, docDeliveries };
}

describe('[core:move-folder-subtree] moving a folder with its whole subtree', () => {
  it('[core:move-folder-subtree] inside the space: one UPDATE rewrites the paths, only the moved folder changes parent and position', async () => {
    const t = await tree();
    const acmeBefore = await folderRow(t.acme);

    const { response, replayed } = await core.moveFolder(fx.ctx, t.actives, toFolder(fx.spaceId, t.irma), key());

    expect(replayed).toBe(false);
    expect(response).toEqual({ id: t.actives, spaceId: fx.spaceId, parentFolderId: t.irma });
    expect(await folderRow(t.actives)).toMatchObject({ parent_folder_id: t.irma, path_ids: [t.irma, t.actives], position: 'a0' });
    expect(await folderRow(t.acme)).toEqual({ ...acmeBefore, path_ids: [t.irma, t.actives, t.acme] });
    expect(await listRow(t.deliveries)).toMatchObject({ space_id: fx.spaceId, folder_id: t.acme });
    expect((await docRow(t.docActives.id))?.folder_id).toBe(t.actives);
    const { spaces } = await getHierarchy(testDb.db, fx.ctx);
    const top = spaces.find((entry) => entry.id === fx.spaceId)?.folders;
    expect(top?.map((folder) => [folder.name, folder.folders.map((child) => child.name)])).toEqual([
      ['Clients', []],
      ['Sibling', ['Active']],
    ]);

    await core.moveFolder(fx.ctx, t.actives, toFolder(fx.spaceId, null), key());
    expect(await folderRow(t.actives)).toMatchObject({ parent_folder_id: null, path_ids: [t.actives] });
    expect((await folderRow(t.acme))?.path_ids).toEqual([t.actives, t.acme]);
  });

  it('[core:move-folder-subtree] between spaces: the folders and the lists of the subtree change space in the same command, the docs keep their folder or list', async () => {
    const t = await tree();
    const other = await space('Another space');
    const otherTop = await folderIn(other, null, 'Destination');
    const taskId = (await core.createTask(fx.ctx, { listId: t.deliveries, title: 'In the list deep' }, key())).response.id;
    const statusesBefore = await rows('SELECT id, list_id FROM statuses WHERE list_id = $1 ORDER BY id', [t.deliveries]);

    await core.moveFolder(fx.ctx, t.clients, toFolder(other, otherTop), key());

    for (const id of [t.clients, t.actives, t.acme]) expect((await folderRow(id))?.space_id).toBe(other);
    expect((await folderRow(t.clients))?.path_ids).toEqual([otherTop, t.clients]);
    expect((await folderRow(t.acme))?.path_ids).toEqual([otherTop, t.clients, t.actives, t.acme]);
    expect(await listRow(t.deliveries)).toMatchObject({ space_id: other, folder_id: t.acme });
    expect(await listRow(t.prospecting)).toMatchObject({ space_id: other, folder_id: t.clients });
    expect(await docRow(t.docDeliveries.id)).toMatchObject({ list_id: t.deliveries, folder_id: null, space_id: null });
    expect(await rows('SELECT id, list_id FROM statuses WHERE list_id = $1 ORDER BY id', [t.deliveries])).toEqual(statusesBefore);
    expect((await core.getTask(fx.ctx, taskId)).listId).toBe(t.deliveries);
    expect((await folderRow(t.irma))?.space_id).toBe(fx.spaceId);
  });

  it('[core:move-folder-subtree] the archived subfolder, the archived list and the task in the trash move with the subtree, and restoring them afterwards works', async () => {
    const t = await tree();
    const other = await space('Destination with archived');
    const archivedList = await listIn(fx.spaceId, t.actives, 'Archived list');
    const archivedFolder = await folderIn(fx.spaceId, t.clients, 'Subfolder archived');
    await testDb.pool.query('UPDATE lists SET archived_at = now() WHERE id = $1', [archivedList]);
    await testDb.pool.query('UPDATE folders SET archived_at = now() WHERE id = $1', [archivedFolder]);
    const task = (await core.createTask(fx.ctx, { listId: t.deliveries, title: 'Going to Trash' }, key())).response;
    await core.deleteTask(fx.ctx, task.id, { expectedRevision: task.revision }, key());

    await core.moveFolder(fx.ctx, t.clients, toFolder(other, null), key());

    expect((await folderRow(archivedFolder))?.space_id).toBe(other);
    expect((await listRow(archivedList))?.space_id).toBe(other);
    await core.restoreFromTrash(fx.ctx, task.id, key());
    const restored = await core.getTask(fx.ctx, task.id);
    expect(restored.listId).toBe(t.deliveries);
    const { spaces } = await getHierarchy(testDb.db, fx.ctx);
    const deliveries = spaces.find((entry) => entry.id === other)?.folders[0]?.folders[0]?.folders[0]?.lists[0];
    expect(deliveries?.id).toBe(t.deliveries);
  });

  it('[core:move-folder-subtree] refuses the cycle, the height (an archived folder counts), the parent in another space and what does not exist or is archived, with nothing written', async () => {
    const t = await tree();
    const other = await space('Another');
    const otherFolder = await folderIn(other, null, "The other's folder");
    const deepParent = await folderIn(fx.spaceId, t.irma, 'Sibling 2');
    const archived = await folderIn(fx.spaceId, null, 'Archived one');
    const underArchived = await folderIn(fx.spaceId, archived, 'Under archived');
    const fourth = await folderIn(fx.spaceId, t.acme, 'Fourth level');
    await testDb.pool.query('UPDATE folders SET archived_at = now() WHERE id = ANY($1)', [[fourth, archived]]);

    await expectRefusals([
      [() => core.moveFolder(fx.ctx, t.clients, toFolder(fx.spaceId, t.acme), key()), issue('parentFolderId', 'folder_cycle')],
      [() => core.moveFolder(fx.ctx, t.clients, toFolder(fx.spaceId, t.clients), key()), issue('parentFolderId', 'folder_cycle')],
      [() => core.moveFolder(fx.ctx, t.clients, toFolder(fx.spaceId, t.irma), key()), issue('parentFolderId', 'folder_too_deep')],
      [() => core.moveFolder(fx.ctx, t.actives, toFolder(fx.spaceId, deepParent), key()), issue('parentFolderId', 'folder_too_deep')],
      [() => core.moveFolder(fx.ctx, t.actives, toFolder(fx.spaceId, otherFolder), key()), issue('parentFolderId', 'folder_outside_space')],
      [() => core.moveFolder(fx.ctx, randomUUID(), toFolder(fx.spaceId, null), key()), { kind: 'not_found', resource: 'folder' }],
      [() => core.moveFolder(fx.ctx, archived, toFolder(fx.spaceId, null), key()), { kind: 'not_found', resource: 'folder' }],
      [() => core.moveFolder(fx.ctx, underArchived, toFolder(fx.spaceId, null), key()), { kind: 'not_found', resource: 'folder' }],
      [() => core.moveFolder(fx.ctx, t.actives, toFolder(randomUUID(), null), key()), { kind: 'not_found', resource: 'space' }],
      [() => core.moveFolder(fx.ctx, t.actives, toFolder(fx.spaceId, randomUUID()), key()), { kind: 'not_found', resource: 'folder' }],
      [() => core.moveFolder(fx.ctx, t.actives, toFolder(fx.spaceId, underArchived), key()), { kind: 'not_found', resource: 'folder' }],
    ]);
    await testDb.pool.query('DELETE FROM folders WHERE id = $1', [fourth]);
    await core.moveFolder(fx.ctx, t.clients, toFolder(fx.spaceId, t.irma), key());
    expect((await folderRow(t.acme))?.path_ids).toHaveLength(4);
  });
});

describe('[core:move-list-across-spaces] moving a list', () => {
  it('[core:move-list-across-spaces] into a folder, out of it and to another space; tasks, statuses, favorites and views stay', async () => {
    const t = await tree();
    const other = await space('Personal');
    const task = (await core.createTask(fx.ctx, { listId: t.prospecting, title: 'Call the client' }, key())).response;
    await core.setFavorite(fx.ctx, { kind: 'list', id: t.prospecting }, key());
    const options = ViewOptions.parse({ version: 1, sort: 'manual', groupBy: 'status', columns: [], priorities: [], types: [], showClosed: true, tagIds: [], cardFieldIds: [], query: '', filter: null });
    const view = (await core.createView(fx.ctx, t.prospecting, { kind: 'list', name: 'My view', options }, key())).response;
    const statusesBefore = await rows('SELECT id, name FROM statuses WHERE list_id = $1 ORDER BY id', [t.prospecting]);

    expect((await core.moveList(fx.ctx, t.prospecting, toList(fx.spaceId, t.irma), key())).response).toEqual({ id: t.prospecting, spaceId: fx.spaceId, folderId: t.irma });
    expect(await listRow(t.prospecting)).toMatchObject({ space_id: fx.spaceId, folder_id: t.irma });
    await core.moveList(fx.ctx, t.prospecting, toList(fx.spaceId, null), key());
    expect(await listRow(t.prospecting)).toMatchObject({ folder_id: null });
    await core.moveList(fx.ctx, t.prospecting, toList(other, null), key());
    expect(await listRow(t.prospecting)).toMatchObject({ space_id: other, folder_id: null });

    expect((await core.getTask(fx.ctx, task.id)).listId).toBe(t.prospecting);
    expect(await rows('SELECT id, name FROM statuses WHERE list_id = $1 ORDER BY id', [t.prospecting])).toEqual(statusesBefore);
    expect((await core.listFavorites(fx.ctx)).lists.map((entry) => entry.listId)).toEqual([t.prospecting]);
    expect((await core.listViews(fx.ctx, t.prospecting)).items.map((entry) => entry.id)).toContain(view.id);
    const { spaces } = await getHierarchy(testDb.db, fx.ctx);
    expect(spaces.find((entry) => entry.id === other)?.lists.map((list) => list.id)).toEqual([t.prospecting]);
  });

  it('[core:move-list-across-spaces] refuses what does not exist or is archived (D4) and a folder of another space, with nothing written', async () => {
    const t = await tree();
    const other = await space('Another');
    const otherFolder = await folderIn(other, null, "The other's folder");
    const archivedList = await listIn(fx.spaceId, null, 'Archived list');
    const archivedFolder = await folderIn(fx.spaceId, null, 'Archived folder');
    const listUnderArchived = await listIn(fx.spaceId, archivedFolder, 'Under archived');
    await testDb.pool.query('UPDATE lists SET archived_at = now() WHERE id = $1', [archivedList]);
    await testDb.pool.query('UPDATE folders SET archived_at = now() WHERE id = $1', [archivedFolder]);

    await expectRefusals([
      [() => core.moveList(fx.ctx, t.deliveries, toList(fx.spaceId, otherFolder), key()), issue('folderId', 'folder_outside_space')],
      [() => core.moveList(fx.ctx, randomUUID(), toList(fx.spaceId, null), key()), { kind: 'not_found', resource: 'list' }],
      [() => core.moveList(fx.ctx, archivedList, toList(fx.spaceId, null), key()), { kind: 'not_found', resource: 'list' }],
      [() => core.moveList(fx.ctx, listUnderArchived, toList(fx.spaceId, null), key()), { kind: 'not_found', resource: 'list' }],
      [() => core.moveList(fx.ctx, t.deliveries, toList(randomUUID(), null), key()), { kind: 'not_found', resource: 'space' }],
      [() => core.moveList(fx.ctx, t.deliveries, toList(fx.spaceId, archivedFolder), key()), { kind: 'not_found', resource: 'folder' }],
      [() => core.moveList(fx.ctx, t.deliveries, toList(fx.spaceId, randomUUID()), key()), { kind: 'not_found', resource: 'folder' }],
    ]);
  });
});

describe('[core:move-doc] moving a doc', () => {
  it('[core:move-doc] to the three kinds of place, also between spaces, without raising the revision nor republishing; updated_at only when the place changes', async () => {
    const t = await tree();
    const other = await space('Another');
    const doc = await docIn(at('space', fx.spaceId), 'Movable doc');
    const before = await docRow(doc.id);
    const updatedByBefore = (await core.getDoc(fx.ctx, doc.id)).updatedByActorId;

    for (const location of [at('folder', t.irma), at('list', t.deliveries), at('space', other), at('space', fx.spaceId)]) {
      const { response } = await core.moveDoc(fx.ctx, doc.ref, toDoc(location), key());
      expect(response).toEqual({ id: doc.id, ref: doc.ref, location });
    }
    const after = await docRow(doc.id);
    expect(after).toMatchObject({ space_id: fx.spaceId, folder_id: null, list_id: null, revision: before?.revision, projection_revision: before?.projection_revision });
    expect(after?.updated_at.getTime()).toBeGreaterThanOrEqual(before?.updated_at.getTime() ?? 0);
    expect((await core.getDoc(fx.ctx, doc.id)).updatedByActorId).toBe(updatedByBefore);
    const activity = (await moveActivity()).filter((row) => row.operation === 'move_doc');
    expect(activity).toHaveLength(4);
    for (const row of activity) expect(row).toMatchObject({ item_id: doc.id, revision: null, session_id: null });
    expect(activity[0]?.before).toMatchObject({ location: { kind: 'space', id: fx.spaceId }, spaceId: fx.spaceId });
    expect(activity[2]?.after).toMatchObject({ location: { kind: 'space', id: other }, spaceId: other });
    for (const row of activity) expect(row.after).not.toHaveProperty('archivedAt');

    const sibling = await docIn(at('space', fx.spaceId), 'Brother');
    const settled = await docRow(doc.id);
    await core.moveDoc(fx.ctx, doc.id, toDoc(at('space', fx.spaceId), { beforeDocId: sibling.id }), key());
    const reordered = await docRow(doc.id);
    expect(reordered?.updated_at.getTime()).toBe(settled?.updated_at.getTime());
    expect(await docOrder('space_id', fx.spaceId)).toEqual([sibling.id, doc.id]);
  });

  it('[core:move-doc] the archived doc, the doc in the trash and the doc whose place is archived are not_found, with nothing written', async () => {
    const t = await tree();
    const archived = await docIn(at('space', fx.spaceId), 'Archived');
    await core.archiveDoc(fx.ctx, archived.id, key());
    const trashed = await docIn(at('space', fx.spaceId), 'In Trash');
    await core.deleteDoc(fx.ctx, trashed.id, key());
    const archivedFolder = await folderIn(fx.spaceId, null, 'Archived folder');
    const inArchived = await docIn(at('folder', archivedFolder), 'In the folder archived');
    const archivedList = await listIn(fx.spaceId, null, 'Archived list');
    const inArchivedList = await docIn(at('list', archivedList), 'In the list archived');
    await testDb.pool.query('UPDATE folders SET archived_at = now() WHERE id = $1', [archivedFolder]);
    await testDb.pool.query('UPDATE lists SET archived_at = now() WHERE id = $1', [archivedList]);
    const notFoundDoc = { kind: 'not_found', resource: 'doc' };

    await expectRefusals([
      [() => core.moveDoc(fx.ctx, archived.id, toDoc(at('folder', t.irma)), key()), notFoundDoc],
      [() => core.moveDoc(fx.ctx, trashed.ref, toDoc(at('folder', t.irma)), key()), notFoundDoc],
      [() => core.moveDoc(fx.ctx, inArchived.id, toDoc(at('folder', t.irma)), key()), notFoundDoc],
      [() => core.moveDoc(fx.ctx, inArchivedList.id, toDoc(at('folder', t.irma)), key()), notFoundDoc],
      [() => core.moveDoc(fx.ctx, 'DOC-999', toDoc(at('folder', t.irma)), key()), notFoundDoc],
      [() => core.moveDoc(fx.ctx, t.docActives.id, toDoc(at('list', randomUUID())), key()), { kind: 'not_found', resource: 'list' }],
      [() => core.moveDoc(fx.ctx, t.docActives.id, toDoc(at('folder', archivedFolder)), key()), { kind: 'not_found', resource: 'folder' }],
      [() => core.moveDoc(fx.ctx, t.docActives.id, toDoc(at('space', randomUUID())), key()), { kind: 'not_found', resource: 'space' }],
    ]);
  });
});

describe('[core:reorder-structure] the manual order of spaces, folders, lists and docs', () => {
  it('[core:reorder-structure] the four kinds reorder between neighbors, also not adjacent ones', async () => {
    const [s1, s2, s3] = [fx.spaceId, await space('B'), await space('C')];
    await core.reorderSpace(fx.ctx, s3, { beforeSpaceId: null, afterSpaceId: s1 }, key());
    expect(await orderOf('spaces', 'true', [])).toEqual([s3, s1, s2]);
    await core.reorderSpace(fx.ctx, s1, { beforeSpaceId: s3, afterSpaceId: s2 }, key());
    expect(await orderOf('spaces', 'true', [])).toEqual([s3, s1, s2]);
    await core.reorderSpace(fx.ctx, s3, { beforeSpaceId: s2, afterSpaceId: null }, key());
    expect(await orderOf('spaces', 'true', [])).toEqual([s1, s2, s3]);

    const [f1, f2, f3] = [await folderIn(s1, null, 'F1'), await folderIn(s1, null, 'F2'), await folderIn(s1, null, 'F3')];
    await core.moveFolder(fx.ctx, f3, toFolder(s1, null, { afterFolderId: f1 }), key());
    expect(await orderOf('folders', 'space_id = $2 AND parent_folder_id IS NULL', [s1])).toEqual([f3, f1, f2]);

    const [l1, l2] = [await listIn(s1, f1, 'L1'), await listIn(s1, f1, 'L2')];
    await core.moveList(fx.ctx, l2, toList(s1, f1, { afterListId: l1 }), key());
    expect(await orderOf('lists', 'folder_id = $2', [f1])).toEqual([l2, l1]);

    const [d1, d2, d3] = [await docIn(at('folder', f1), 'D1'), await docIn(at('folder', f1), 'D2'), await docIn(at('folder', f1), 'D3')];
    await core.moveDoc(fx.ctx, d1.id, toDoc(at('folder', f1), { beforeDocId: d2.id, afterDocId: d3.id }), key());
    expect(await docOrder('folder_id', f1)).toEqual([d2.id, d1.id, d3.id]);
    const { spaces } = await getHierarchy(testDb.db, fx.ctx);
    expect(spaces.map((entry) => entry.id)).toEqual([s1, s2, s3]);
  });

  it('[core:reorder-structure] a neighbor of another kind or container, the item itself, an archived or trashed sibling and the pair out of order are order, with nothing written', async () => {
    const t = await tree();
    const s2 = await space('Another');
    const [f1, f2] = [await folderIn(fx.spaceId, t.irma, 'F1'), await folderIn(fx.spaceId, t.irma, 'F2')];
    const archivedFolder = await folderIn(fx.spaceId, t.irma, 'Archived one');
    await testDb.pool.query('UPDATE folders SET archived_at = now() WHERE id = $1', [archivedFolder]);
    const [l1, l2] = [await listIn(fx.spaceId, t.irma, 'L1'), await listIn(fx.spaceId, t.irma, 'L2')];
    const [d1, d2] = [await docIn(at('folder', t.irma), 'D1'), await docIn(at('folder', t.irma), 'D2')];
    const trashed = await docIn(at('folder', t.irma), 'In Trash');
    await core.deleteDoc(fx.ctx, trashed.id, key());
    const archivedSpace = await space('Archived');
    await testDb.pool.query('UPDATE spaces SET archived_at = now() WHERE id = $1', [archivedSpace]);

    await expectRefusals([
      [() => core.reorderSpace(fx.ctx, s2, { beforeSpaceId: s2, afterSpaceId: null }, key()), order],
      [() => core.reorderSpace(fx.ctx, s2, { beforeSpaceId: archivedSpace, afterSpaceId: null }, key()), order],
      [() => core.reorderSpace(fx.ctx, s2, { beforeSpaceId: t.irma, afterSpaceId: null }, key()), order],
      [() => core.reorderSpace(fx.ctx, archivedSpace, { beforeSpaceId: null, afterSpaceId: null }, key()), { kind: 'not_found', resource: 'space' }],
      [() => core.moveFolder(fx.ctx, f1, toFolder(fx.spaceId, t.irma, { beforeFolderId: l1 }), key()), order],
      [() => core.moveFolder(fx.ctx, f1, toFolder(fx.spaceId, t.irma, { beforeFolderId: t.clients }), key()), order],
      [() => core.moveFolder(fx.ctx, f1, toFolder(fx.spaceId, t.irma, { afterFolderId: f1 }), key()), order],
      [() => core.moveFolder(fx.ctx, f1, toFolder(fx.spaceId, t.irma, { beforeFolderId: archivedFolder }), key()), order],
      [() => core.moveFolder(fx.ctx, f1, toFolder(fx.spaceId, t.irma, { beforeFolderId: f2, afterFolderId: f2 }), key()), order],
      [() => core.moveList(fx.ctx, l1, toList(fx.spaceId, t.irma, { beforeListId: l2, afterListId: l1 }), key()), order],
      [() => core.moveList(fx.ctx, l2, toList(fx.spaceId, t.irma, { beforeListId: t.deliveries }), key()), order],
      [() => core.moveDoc(fx.ctx, d1.id, toDoc(at('folder', t.irma), { beforeDocId: trashed.id }), key()), order],
      [() => core.moveDoc(fx.ctx, d1.id, toDoc(at('folder', t.irma), { afterDocId: d1.id }), key()), order],
      [() => core.moveDoc(fx.ctx, d2.id, toDoc(at('folder', t.irma), { beforeDocId: t.docActives.id }), key()), order],
    ]);
    await expectRefusals([[() => core.moveFolder(fx.ctx, t.actives, toFolder(fx.spaceId, t.irma, { beforeFolderId: f2, afterFolderId: f1 }), key()), order]]);
  });

  it('[core:reorder-structure] the same place and order write no activity; another place keeping the position does', async () => {
    const s2 = await space('Another');
    const f1 = await folderIn(fx.spaceId, null, 'F1');
    const l1 = await listIn(fx.spaceId, f1, 'L1');
    const d1 = await docIn(at('folder', f1), 'D1');
    const docBefore = await docRow(d1.id);

    await core.reorderSpace(fx.ctx, s2, { beforeSpaceId: fx.spaceId, afterSpaceId: null }, key());
    await core.moveFolder(fx.ctx, f1, toFolder(fx.spaceId, null), key());
    await core.moveList(fx.ctx, l1, toList(fx.spaceId, f1), key());
    await core.moveDoc(fx.ctx, d1.id, toDoc(at('folder', f1)), key());
    expect(await moveActivity()).toEqual([]);
    expect((await docRow(d1.id))?.updated_at.getTime()).toBe(docBefore?.updated_at.getTime());

    const l2 = await listIn(fx.spaceId, null, 'L2');
    await core.moveList(fx.ctx, l1, toList(fx.spaceId, null, { beforeListId: l2 }), key());
    const [row] = await moveActivity();
    expect(row).toMatchObject({ operation: 'move_list', item_id: null, revision: null });
    expect(row?.before).toEqual({ id: l1, spaceId: fx.spaceId, folderId: f1, position: 'a0' });
    expect(row?.after).toMatchObject({ id: l1, spaceId: fx.spaceId, folderId: null });
  });

  it('[core:reorder-structure] to the end above archived and trashed siblings, so restoring one never collides (D7)', async () => {
    const f1 = await folderIn(fx.spaceId, null, 'F1');
    const visible = await docIn(at('folder', f1), 'Visible');
    const archived = await docIn(at('folder', f1), 'Archived');
    const trashed = await docIn(at('folder', f1), 'In Trash');
    await core.archiveDoc(fx.ctx, archived.id, key());
    await core.deleteDoc(fx.ctx, trashed.id, key());
    const moved = await docIn(at('space', fx.spaceId), 'Moved');

    await core.moveDoc(fx.ctx, moved.id, toDoc(at('folder', f1), { beforeDocId: visible.id }), key());
    const positions = await rows<{ item_id: string; position: string }>('SELECT item_id, position FROM docs WHERE folder_id = $1 ORDER BY position, item_id', [f1]);
    expect(positions.at(-1)?.item_id).toBe(moved.id);
    await core.restoreDoc(fx.ctx, archived.id, key());
    await core.restoreDocFromTrash(fx.ctx, trashed.id, key());
    expect(new Set(positions.map((row) => row.position)).size).toBe(4);
    expect(await docOrder('folder_id', f1)).toEqual([visible.id, archived.id, trashed.id, moved.id]);

    const [l1, l2] = [await listIn(fx.spaceId, null, 'L1'), await listIn(fx.spaceId, null, 'L2')];
    await testDb.pool.query('UPDATE lists SET archived_at = now() WHERE id = $1', [l2]);
    const l3 = await listIn(fx.spaceId, f1, 'L3');
    await core.moveList(fx.ctx, l3, toList(fx.spaceId, null, { beforeListId: l1 }), key());
    expect((await orderOf('lists', 'space_id = $2 AND folder_id IS NULL', [fx.spaceId])).filter((id) => [l1, l2, l3].includes(id))).toEqual([l1, l2, l3]);
  });

  it('[core:reorder-structure] rebalances the place when the neighbors have no key between them, with repeated keys and hidden siblings', async () => {
    const [s2, s3] = [await space('B'), await space('C')];
    await testDb.pool.query(`UPDATE spaces SET position = 'a0' WHERE workspace_id = $1`, [fx.workspaceId]);
    const spaceOrder = await orderOf('spaces', 'true', []);
    const [first, second, third] = spaceOrder;
    await core.reorderSpace(fx.ctx, String(third), { beforeSpaceId: String(first), afterSpaceId: String(second) }, key());
    expect(await orderOf('spaces', 'true', [])).toEqual([first, third, second]);
    expect(new Set((await rows<{ position: string }>('SELECT position FROM spaces WHERE workspace_id = $1', [fx.workspaceId])).map((row) => row.position)).size).toBe(3);
    expect(new Set(spaceOrder)).toEqual(new Set([fx.spaceId, s2, s3]));

    const [f1, f2, f3] = [await folderIn(fx.spaceId, null, 'F1'), await folderIn(fx.spaceId, null, 'F2'), await folderIn(fx.spaceId, null, 'F3')];
    await testDb.pool.query(`UPDATE folders SET position = '!!' WHERE id = $1`, [f1]);
    await testDb.pool.query(`UPDATE folders SET archived_at = now() WHERE id = $1`, [f2]);
    await core.moveFolder(fx.ctx, f3, toFolder(fx.spaceId, null, { afterFolderId: f1 }), key());
    expect(await orderOf('folders', 'parent_folder_id IS NULL AND archived_at IS NULL', [])).toEqual([f3, f1]);
    expect(new Set((await rows<{ position: string }>('SELECT position FROM folders WHERE workspace_id = $1', [fx.workspaceId])).map((row) => row.position)).size).toBe(3);

    const [d1, d2] = [await docIn(at('space', fx.spaceId), 'D1'), await docIn(at('space', fx.spaceId), 'D2')];
    await testDb.pool.query(`UPDATE docs SET position = 'zz' WHERE item_id = $1`, [d2.id]);
    const moved = await docIn(at('folder', f3), 'Moved');
    await core.moveDoc(fx.ctx, moved.id, toDoc(at('space', fx.spaceId)), key());
    expect(await docOrder('space_id', fx.spaceId)).toEqual([d1.id, d2.id, moved.id]);
  });
});

describe('[core:move-ai-policy] the AI policy confirmation, checked by the server', () => {
  it('[core:move-ai-policy] folder, list and doc in the two directions: unconfirmed or different is refused, confirmed writes', async () => {
    const cloud = fx.spaceId;
    const local = await space('Local only', 'local_only');
    const toLocal = { from: 'allowed', to: 'local_only' } as const;
    const toCloud = { from: 'local_only', to: 'allowed' } as const;
    const unconfirmed = issue('aiPolicyChange', 'ai_policy_change_unconfirmed');
    const folder = await folderIn(cloud, null, 'Folder from the cloud');
    const list = await listIn(cloud, null, 'List from the cloud');
    const doc = await docIn(at('space', cloud), 'Doc from the cloud');

    await expectRefusals([
      [() => core.moveFolder(fx.ctx, folder, toFolder(local, null), key()), unconfirmed],
      [() => core.moveFolder(fx.ctx, folder, toFolder(local, null, { aiPolicyChange: toCloud }), key()), unconfirmed],
      [() => core.moveFolder(fx.ctx, folder, toFolder(local, null, { aiPolicyChange: { from: 'allowed', to: 'allowed' } }), key()), unconfirmed],
      [() => core.moveList(fx.ctx, list, toList(local, null, { aiPolicyChange: null }), key()), unconfirmed],
      [() => core.moveDoc(fx.ctx, doc.id, toDoc(at('space', local)), key()), unconfirmed],
    ]);
    await core.moveFolder(fx.ctx, folder, toFolder(local, null, { aiPolicyChange: toLocal }), key());
    await core.moveList(fx.ctx, list, toList(local, null, { aiPolicyChange: toLocal }), key());
    await core.moveDoc(fx.ctx, doc.id, toDoc(at('space', local), { aiPolicyChange: toLocal }), key());
    expect((await folderRow(folder))?.space_id).toBe(local);
    expect((await listRow(list))?.space_id).toBe(local);
    expect((await docRow(doc.id))?.space_id).toBe(local);

    await expectRefusals([
      [() => core.moveFolder(fx.ctx, folder, toFolder(cloud, null, { aiPolicyChange: toLocal }), key()), unconfirmed],
      [() => core.moveList(fx.ctx, list, toList(cloud, null), key()), unconfirmed],
      [() => core.moveDoc(fx.ctx, doc.id, toDoc(at('space', cloud), { aiPolicyChange: toLocal }), key()), unconfirmed],
    ]);
    await core.moveFolder(fx.ctx, folder, toFolder(cloud, null, { aiPolicyChange: toCloud }), key());
    await core.moveList(fx.ctx, list, toList(cloud, null, { aiPolicyChange: toCloud }), key());
    await core.moveDoc(fx.ctx, doc.id, toDoc(at('space', cloud), { aiPolicyChange: toCloud }), key());
    expect((await folderRow(folder))?.space_id).toBe(cloud);
  });

  it('[core:move-ai-policy] without a change of policy the field is ignored, even with the two policies equal or a change that does not apply', async () => {
    const other = await space('Also in the cloud');
    const folder = await folderIn(fx.spaceId, null, 'Folder');
    const list = await listIn(fx.spaceId, null, 'List');
    const doc = await docIn(at('space', fx.spaceId), 'Doc');
    await core.moveFolder(fx.ctx, folder, toFolder(other, null, { aiPolicyChange: { from: 'allowed', to: 'allowed' } }), key());
    await core.moveList(fx.ctx, list, toList(other, null, { aiPolicyChange: { from: 'allowed', to: 'local_only' } }), key());
    await core.moveDoc(fx.ctx, doc.id, toDoc(at('space', other)), key());
    await core.moveDoc(fx.ctx, doc.id, toDoc(at('list', list), { aiPolicyChange: { from: 'local_only', to: 'allowed' } }), key());
    expect((await folderRow(folder))?.space_id).toBe(other);
    expect((await listRow(list))?.space_id).toBe(other);
    expect((await docRow(doc.id))?.list_id).toBe(list);
  });

  it('[core:move-ai-policy] a policy changed after the person saw it refuses the old confirmation', async () => {
    const target = await space('Changed policy');
    const list = await listIn(fx.spaceId, null, 'List');
    await core.setSpaceAiPolicy(fx.ctx, target, { aiPolicy: 'local_only' }, key());
    expect(await domainErrorOf(core.moveList(fx.ctx, list, toList(target, null), key()))).toEqual(issue('aiPolicyChange', 'ai_policy_change_unconfirmed'));
    const origin = await space('Source');
    const folder = await folderIn(origin, null, 'Folder');
    await core.setSpaceAiPolicy(fx.ctx, origin, { aiPolicy: 'local_only' }, key());
    await core.setSpaceAiPolicy(fx.ctx, target, { aiPolicy: 'allowed' }, key());
    expect(await domainErrorOf(core.moveFolder(fx.ctx, folder, toFolder(target, null, { aiPolicyChange: { from: 'allowed', to: 'local_only' } }), key()))).toEqual(
      issue('aiPolicyChange', 'ai_policy_change_unconfirmed'),
    );
    expect((await folderRow(folder))?.space_id).toBe(origin);
  });
});

describe('[core:move-structure-idempotency] the key of the moves', () => {
  it('[core:move-structure-idempotency] the repeat returns the stored response with no new activity; the same key with another request is idempotency', async () => {
    const [f1, f2] = [await folderIn(fx.spaceId, null, 'F1'), await folderIn(fx.spaceId, null, 'F2')];
    const list = await listIn(fx.spaceId, null, 'List');
    const doc = await docIn(at('space', fx.spaceId), 'Doc');
    const other = await space('Another');
    const local = await space('Local only', 'local_only');
    const idempotency = { kind: 'conflict', reason: 'idempotency' };

    const folderKey = key();
    const first = await core.moveFolder(fx.ctx, f1, toFolder(fx.spaceId, f2), folderKey);
    const again = await core.moveFolder(fx.ctx, f1, toFolder(fx.spaceId, f2), folderKey);
    expect(again).toEqual({ response: first.response, replayed: true });
    const listKey = key();
    await core.moveList(fx.ctx, list, toList(fx.spaceId, f2), listKey);
    expect((await core.moveList(fx.ctx, list, toList(fx.spaceId, f2), listKey)).replayed).toBe(true);
    const docKey = key();
    await core.moveDoc(fx.ctx, doc.id, toDoc(at('folder', f2)), docKey);
    expect((await core.moveDoc(fx.ctx, doc.id, toDoc(at('folder', f2)), docKey)).replayed).toBe(true);
    const spaceKey = key();
    await core.reorderSpace(fx.ctx, other, { beforeSpaceId: null, afterSpaceId: fx.spaceId }, spaceKey);
    expect((await core.reorderSpace(fx.ctx, other, { beforeSpaceId: null, afterSpaceId: fx.spaceId }, spaceKey)).replayed).toBe(true);
    expect((await moveActivity()).map((row) => row.operation)).toEqual(['move_folder', 'move_list', 'move_doc', 'reorder_space']);

    await expectRefusals([
      [() => core.moveFolder(fx.ctx, f1, toFolder(fx.spaceId, null), folderKey), idempotency],
      [() => core.moveList(fx.ctx, list, toList(fx.spaceId, f2, { afterListId: list }), listKey), idempotency],
      [() => core.moveList(fx.ctx, list, toList(fx.spaceId, f2, { aiPolicyChange: { from: 'allowed', to: 'local_only' } }), listKey), idempotency],
      [() => core.moveDoc(fx.ctx, doc.id, toDoc(at('folder', f1)), docKey), idempotency],
      [() => core.reorderSpace(fx.ctx, other, { beforeSpaceId: fx.spaceId, afterSpaceId: null }, spaceKey), idempotency],
    ]);

    const localKey = key();
    expect(await domainErrorOf(core.moveList(fx.ctx, list, toList(local, null), localKey))).toEqual(issue('aiPolicyChange', 'ai_policy_change_unconfirmed'));
    const confirmed = await core.moveList(fx.ctx, list, toList(local, null, { aiPolicyChange: { from: 'allowed', to: 'local_only' } }), localKey);
    expect(confirmed).toEqual({ response: { id: list, spaceId: local, folderId: null }, replayed: false });
  });

  it('[core:move-structure-idempotency] the activity of D14: before and after with space, parent and position, null item_id and after.id on the containers, never archivedAt', async () => {
    const other = await space('Another');
    const f1 = await folderIn(fx.spaceId, null, 'F1');
    const list = await listIn(fx.spaceId, null, 'List');
    const doc = await docIn(at('space', fx.spaceId), 'Doc');
    await core.moveFolder(fx.ctx, f1, toFolder(other, null), key());
    await core.moveList(fx.ctx, list, toList(other, f1), key());
    await core.moveDoc(fx.ctx, doc.id, toDoc(at('list', list)), key());
    await core.reorderSpace(fx.ctx, other, { beforeSpaceId: null, afterSpaceId: fx.spaceId }, key());

    const activity = await moveActivity();
    expect(activity).toEqual([
      {
        operation: 'move_folder',
        item_id: null,
        before: { id: f1, spaceId: fx.spaceId, parentFolderId: null, position: 'a0' },
        after: { id: f1, spaceId: other, parentFolderId: null, position: 'a0' },
        revision: null,
        session_id: null,
      },
      {
        operation: 'move_list',
        item_id: null,
        before: { id: list, spaceId: fx.spaceId, folderId: null, position: anyPosition },
        after: { id: list, spaceId: other, folderId: f1, position: 'a0' },
        revision: null,
        session_id: null,
      },
      {
        operation: 'move_doc',
        item_id: doc.id,
        before: { id: doc.id, ref: doc.ref, location: { kind: 'space', id: fx.spaceId }, spaceId: fx.spaceId, position: 'a0' },
        after: { id: doc.id, ref: doc.ref, location: { kind: 'list', id: list }, spaceId: other, position: 'a0' },
        revision: null,
        session_id: null,
      },
      {
        operation: 'reorder_space',
        item_id: null,
        before: { id: other, position: anyPosition },
        after: { id: other, position: anyPosition },
        revision: null,
        session_id: null,
      },
    ]);
    for (const row of activity) expect(row.after).not.toHaveProperty('archivedAt');
  });

  it('[core:move-structure-idempotency] only the person moves: an agent is forbidden, before the key', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const folder = await folderIn(fx.spaceId, null, 'F1');
    const list = await listIn(fx.spaceId, null, 'L1');
    const doc = await docIn(at('space', fx.spaceId), 'D1');
    const forbidden = { kind: 'forbidden' };
    await expectRefusals([
      [() => core.moveFolder(grant.ctx, folder, toFolder(fx.spaceId, null), key()), expect.objectContaining(forbidden)],
      [() => core.moveList(grant.ctx, list, toList(fx.spaceId, null), key()), expect.objectContaining(forbidden)],
      [() => core.moveDoc(grant.ctx, doc.id, toDoc(at('space', fx.spaceId)), key()), expect.objectContaining(forbidden)],
      [() => core.reorderSpace(grant.ctx, fx.spaceId, { beforeSpaceId: null, afterSpaceId: null }, key()), expect.objectContaining(forbidden)],
    ]);
  });
});

describe('[core:doc-created-at-end] a new doc is born at the end of its place', () => {
  it('[core:doc-created-at-end] the doc of the person, of the agent and of the import goes after every row, archived and trashed ones too, and after an invalid key', async () => {
    const folder = await folderIn(fx.spaceId, null, 'Folder');
    const place = at('folder', folder);
    const first = await docIn(place, 'First');
    const archived = await docIn(place, 'Archived');
    const trashed = await docIn(place, 'In Trash');
    await core.archiveDoc(fx.ctx, archived.id, key());
    await core.deleteDoc(fx.ctx, trashed.id, key());
    const person = await docIn(place, 'From the person');
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const agent = (await core.createAgentDoc(grant.ctx, { title: 'Of the agent', location: place }, key())).response;
    const imported = (
      await core.createAgentDoc(grant.ctx, { title: 'Imported', location: place, source: { system: 'obsidian', account: 'Vault', externalId: 'note.md' } }, key())
    ).response;
    expect(await docOrder('folder_id', folder)).toEqual([first.id, archived.id, trashed.id, person.id, agent.id, imported.id]);

    await testDb.pool.query(`UPDATE docs SET position = 'zz' WHERE item_id = $1`, [imported.id]);
    const last = await docIn(place, 'After the bad key');
    const order = await docOrder('folder_id', folder);
    expect(order).toEqual([first.id, archived.id, trashed.id, person.id, agent.id, imported.id, last.id]);
    expect((await docRow(imported.id))?.position).not.toBe('zz');
  });
});

describe('[core:doc-order-in-hierarchy] the docs of the tree by their manual order', () => {
  it('[core:doc-order-in-hierarchy] getHierarchy returns the docs by position at any level', async () => {
    const top = await folderIn(fx.spaceId, null, 'Top');
    const sub = await folderIn(fx.spaceId, top, 'Sub');
    const list = await listIn(fx.spaceId, sub, 'List');
    const places = [at('space', fx.spaceId), at('folder', top), at('folder', sub), at('list', list)];
    const created = [];
    for (const place of places) created.push([await docIn(place, `A ${place.kind}`), await docIn(place, `B ${place.kind}`)] as const);
    for (const [index, [a, b]] of created.entries()) await core.moveDoc(fx.ctx, b.id, toDoc(places[index] ?? place0(), { afterDocId: a.id }), key());

    const { spaces } = await getHierarchy(testDb.db, fx.ctx);
    const home = spaces.find((entry) => entry.id === fx.spaceId);
    const topNode = home?.folders.find((folder) => folder.id === top);
    const subNode = topNode?.folders[0];
    const listNode = subNode?.lists[0];
    const titles = (docs: readonly { title: string }[] | undefined) => docs?.map((doc) => doc.title);
    expect(titles(home?.docs)).toEqual(['B space', 'A space']);
    expect(titles(topNode?.docs)).toEqual(['B folder', 'A folder']);
    expect(titles(subNode?.docs)).toEqual(['B folder', 'A folder']);
    expect(titles(listNode?.docs)).toEqual(['B list', 'A list']);
  });
});

function place0(): DocLocation {
  return at('space', fx.spaceId);
}
