import { AgentRoot, DocLocation, WorkspaceId, type AgentRootInput } from '@physalis/contracts';
import { docs, folders, items, lists, spaces } from '@physalis/db';
import { createCoreFixture, createFolder, createList, createSpace, createTaskViaCore, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../api-core.ts';
import { createCore } from '../../create-core.ts';
import { DomainFailure } from '../domain/errors.ts';
import type { ReadScope } from '../domain/read-scope.ts';
import { indexItem } from '../../modules/brain/persistence/indexing.ts';
import { listHierarchyInScope, locationInScope } from '../../modules/hierarchy/persistence/scoped-hierarchy.ts';
import { admittedTaskIds, docInScope } from './read-scope.ts';

const KEYWORD = 'Nebula';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;

interface Place {
  readonly space: string;
  readonly folder: string | null;
  readonly list: string | null;
}

const archived = new Set<string>();
const localOnly = new Set<string>();
const places = new Map<string, Place>();
const taskPlaces = new Map<string, Place>();
const docPlaces = new Map<string, Place>();
const roots: AgentRootInput[] = [{ kind: 'workspace' }];

const key = () => randomUUID();

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db, { indexDebounceSeconds: 0 });
  fx = await createCoreFixture(testDb.db, 'Single predicate workspace');
  const ws = fx.workspaceId;

  const space = async (name: string, position: string) => {
    const id = (await createSpace(testDb.db, { workspaceId: ws, name, position })).id;
    places.set(id, { space: id, folder: null, list: null });
    return id;
  };
  const folder = async (spaceId: string, name: string) => {
    const id = (await createFolder(testDb.db, { workspaceId: ws, spaceId, name })).id;
    places.set(id, { space: spaceId, folder: id, list: null });
    return id;
  };
  const list = async (spaceId: string, folderId: string | null, name: string) => {
    const id = (await createList(testDb.db, { workspaceId: ws, spaceId, ...(folderId === null ? {} : { folderId }), name })).list.id;
    places.set(id, { space: spaceId, folder: folderId, list: id });
    return id;
  };

  places.set(fx.spaceId, { space: fx.spaceId, folder: null, list: null });
  places.set(fx.listId, { space: fx.spaceId, folder: null, list: fx.listId });
  const folderF = await folder(fx.spaceId, 'Folder');
  const listF = await list(fx.spaceId, folderF, 'Folder list');
  const folderArchived = await folder(fx.spaceId, 'Archived folder');
  const listInArchivedFolder = await list(fx.spaceId, folderArchived, 'Folder list archived');
  const listArchived = await list(fx.spaceId, null, 'Archived list');
  const spaceArchived = await space('Space archived', 'a1');
  const listInArchivedSpace = await list(spaceArchived, null, 'List of the space archived');
  const spaceLocal = await space('Local only space', 'a2');
  const folderLocal = await folder(spaceLocal, 'Folder Local only');
  const listLocal = await list(spaceLocal, folderLocal, 'Local only list');

  for (const [id, place] of places) {
    if (place.list === id) {
      const task = await createTaskViaCore(testDb.db, { workspaceId: ws, actorId: fx.actorId, listId: id, title: `Task ${KEYWORD}` });
      taskPlaces.set(task.id, place);
    }
    const kind = place.list === id ? 'list' : place.folder === id ? 'folder' : 'space';
    const { response } = await core.createDoc(fx.ctx, { title: `Doc ${KEYWORD}`, location: DocLocation.parse({ kind, id }), contentMd: `Text ${KEYWORD}.` }, key());
    docPlaces.set(response.id, place);
    await indexItem(testDb.db, ws, response.id);
    roots.push({ kind, id });
  }

  await core.setSpaceAiPolicy(fx.ctx, spaceLocal, { aiPolicy: 'local_only' }, key());
  localOnly.add(spaceLocal);
  await testDb.db.update(folders).set({ archivedAt: sql`now()` }).where(eq(folders.id, folderArchived));
  await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, listArchived));
  await testDb.db.update(spaces).set({ archivedAt: sql`now()` }).where(eq(spaces.id, spaceArchived));
  for (const id of [folderArchived, listArchived, spaceArchived]) archived.add(id);
  expect([listInArchivedFolder, listInArchivedSpace, listLocal, listF].every((id) => places.has(id))).toBe(true);
});

afterAll(async () => {
  await testDb.dispose();
});

function admits(scope: ReadScope, place: Place): boolean {
  const levels = [place.space, place.folder, place.list].filter((id): id is string => id !== null);
  if (levels.some((id) => archived.has(id))) return false;
  if (scope.hideLocalOnly && localOnly.has(place.space)) return false;
  return scope.roots.some((root) => {
    switch (root.kind) {
      case 'workspace':
        return true;
      case 'space':
        return place.space === root.id;
      case 'folder':
        return place.folder === root.id;
      case 'list':
        return place.list === root.id;
    }
  });
}

const expected = (scope: ReadScope, of: ReadonlyMap<string, Place>) =>
  [...of]
    .filter(([, place]) => admits(scope, place))
    .map(([id]) => id)
    .sort();

const placeSets = () => [...roots.map((root) => [root]), ...roots.slice(1).map((root, index) => [roots[index], root])];
const scopes = () =>
  placeSets().flatMap((set) => [true, false].map((hideLocalOnly) => ({ roots: set.map((root) => AgentRoot.parse(root)), hideLocalOnly })));
const label = (scope: ReadScope) =>
  `${scope.roots.map((root) => `${root.kind}${'id' in root ? ` ${root.id}` : ''}`).join(' + ')} hideLocalOnly=${String(scope.hideLocalOnly)}`;

async function admittedDocs(scope: ReadScope): Promise<string[]> {
  const rows = await testDb.db
    .select({ id: docs.itemId })
    .from(docs)
    .innerJoin(items, and(eq(items.workspaceId, docs.workspaceId), eq(items.id, docs.itemId)))
    .where(and(eq(docs.workspaceId, fx.workspaceId), isNull(items.deletedAt), inArray(docs.itemId, [...docPlaces.keys()]), docInScope(fx.workspaceId, scope)));
  return rows.map((row) => row.id).sort();
}

async function searched(scope: ReadScope, kind: 'task' | 'doc'): Promise<string[]> {
  const page = await core.search(fx.ctx, { q: KEYWORD, limit: 50, kinds: [kind] }, scope);
  return page.items.map((hit) => hit.id).sort();
}

async function hierarchyNodes(scope: ReadScope): Promise<string[]> {
  try {
    return (await listHierarchyInScope(testDb.db, fx.ctx, scope)).nodes.map((node) => node.id).sort();
  } catch (error) {
    if (error instanceof DomainFailure && error.error.kind === 'not_found') return [];
    throw error;
  }
}

describe('[core:read-scope-single-predicate] one predicate for the connection scope', () => {
  it('[core:read-scope-single-predicate] the write targets and the search admit the same tasks, those the three rules admit, for every set of places with and without "Local only"', async () => {
    expect(taskPlaces.size).toBe(6);
    for (const scope of scopes()) {
      const want = expected(scope, taskPlaces);
      const admitted = [...(await testDb.db.transaction((tx) => admittedTaskIds(tx, WorkspaceId.parse(fx.workspaceId), scope, [...taskPlaces.keys()])))].sort();
      expect(admitted, label(scope)).toEqual(want);
      expect(await searched(scope, 'task'), label(scope)).toEqual(want);
    }
  });

  it('[core:read-scope-single-predicate] the docs predicate and the search admit the same docs, those the three rules admit, for every set of places with and without "Local only"', async () => {
    expect(docPlaces.size).toBe(places.size);
    for (const scope of scopes()) {
      const want = expected(scope, docPlaces);
      expect(await admittedDocs(scope), label(scope)).toEqual(want);
      expect(await searched(scope, 'doc'), label(scope)).toEqual(want);
    }
  });

  it('[core:read-scope-single-predicate] the place check of the docs list and the hierarchy of the connection agree on every space, folder and list, as the three rules say', async () => {
    for (const scope of scopes()) {
      const nodes = await hierarchyNodes(scope);
      const want = expected(scope, places);
      const checked: string[] = [];
      for (const [id, place] of places) {
        const kind = place.list === id ? 'list' : place.folder === id ? 'folder' : 'space';
        const inScope = await testDb.db.transaction((tx) => locationInScope(tx, WorkspaceId.parse(fx.workspaceId), scope, DocLocation.parse({ kind, id })));
        if (inScope) checked.push(id);
      }
      expect(checked.sort(), label(scope)).toEqual(want);
      expect(nodes, label(scope)).toEqual(want);
    }
  });
});
