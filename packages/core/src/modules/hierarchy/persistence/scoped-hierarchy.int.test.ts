import { FolderId, ListId, SpaceId, WorkspaceId } from '@physalis/contracts';
import { folders, lists, spaces } from '@physalis/db';
import { createCoreFixture, createFolder, createList, createSpace, createWorkspace, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { getListPath, listHierarchyInScope, locationInScope, rootPathNames } from './scoped-hierarchy.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let fx: CoreFixture;
let strangerSpace: SpaceId;
let id: { work: SpaceId; projects: FolderId; backlog: ListId; research: FolderId; readings: ListId; inbox: ListId; personal: SpaceId; diary: FolderId; journal: ListId; archivedList: ListId; archivedFolder: FolderId; inArchivedFolder: ListId; archivedSpace: SpaceId; inArchivedSpace: ListId; empty: SpaceId };
const ids = {
  work: '',
  projects: '',
  backlog: '',
  research: '',
  readings: '',
  inbox: '',
  personal: '',
  diary: '',
  journal: '',
  archivedList: '',
  archivedFolder: '',
  inArchivedFolder: '',
  archivedSpace: '',
  inArchivedSpace: '',
  empty: '',
};

beforeAll(async () => {
  testDb = await openTestDb();
  const { db } = testDb;
  fx = await createCoreFixture(db, 'Workspace of the hierarchy with scope');
  await db.update(spaces).set({ name: 'Work' }).where(eq(spaces.id, fx.spaceId));
  await db.update(lists).set({ name: 'Inbox', position: 'a0' }).where(eq(lists.id, fx.listId));
  ids.work = fx.spaceId;
  ids.inbox = fx.listId;
  ids.research = (await createFolder(db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Research', position: 'a1' })).id;
  ids.projects = (await createFolder(db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Projects', position: 'a0' })).id;
  await createFolder(db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Empty folder', position: 'a15' });
  ids.readings = (await createList(db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId: ids.research, name: 'Readings' })).list.id;
  ids.backlog = (await createList(db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId: ids.projects, name: 'Backlog' })).list.id;
  await createList(db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Second box', position: 'a1' });
  ids.archivedList = (await createList(db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId: ids.projects, name: 'Archived list', position: 'a1' })).list.id;
  ids.archivedFolder = (await createFolder(db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Archived folder', position: 'a2' })).id;
  ids.inArchivedFolder = (await createList(db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId: ids.archivedFolder, name: 'Folder list archived' })).list.id;

  ids.personal = (await createSpace(db, { workspaceId: fx.workspaceId, name: 'Personal', position: 'a1' })).id;
  ids.diary = (await createFolder(db, { workspaceId: fx.workspaceId, spaceId: ids.personal, name: 'Journal' })).id;
  ids.journal = (await createList(db, { workspaceId: fx.workspaceId, spaceId: ids.personal, folderId: ids.diary, name: 'Records' })).list.id;
  await createList(db, { workspaceId: fx.workspaceId, spaceId: ids.personal, name: 'Loose ideas' });
  ids.archivedSpace = (await createSpace(db, { workspaceId: fx.workspaceId, name: 'Space archived', position: 'a2' })).id;
  ids.inArchivedSpace = (await createList(db, { workspaceId: fx.workspaceId, spaceId: ids.archivedSpace, name: 'List of the space archived' })).list.id;

  ids.empty = (await createSpace(db, { workspaceId: fx.workspaceId, name: 'Empty', position: 'a3' })).id;

  const now = sql`now()`;
  await db.update(lists).set({ archivedAt: now }).where(eq(lists.id, ids.archivedList));
  await db.update(folders).set({ archivedAt: now }).where(eq(folders.id, ids.archivedFolder));
  await db.update(spaces).set({ archivedAt: now }).where(eq(spaces.id, ids.archivedSpace));
  await db.update(spaces).set({ aiPolicy: 'local_only' }).where(eq(spaces.id, ids.personal));

  const stranger = await createWorkspace(db, { name: 'Another workspace' });
  strangerSpace = SpaceId.parse((await createSpace(db, { workspaceId: stranger.id, name: 'Space foreign' })).id);
  id = {
    work: SpaceId.parse(ids.work),
    projects: FolderId.parse(ids.projects),
    backlog: ListId.parse(ids.backlog),
    research: FolderId.parse(ids.research),
    readings: ListId.parse(ids.readings),
    inbox: ListId.parse(ids.inbox),
    personal: SpaceId.parse(ids.personal),
    diary: FolderId.parse(ids.diary),
    journal: ListId.parse(ids.journal),
    archivedList: ListId.parse(ids.archivedList),
    archivedFolder: FolderId.parse(ids.archivedFolder),
    inArchivedFolder: ListId.parse(ids.inArchivedFolder),
    archivedSpace: SpaceId.parse(ids.archivedSpace),
    inArchivedSpace: ListId.parse(ids.inArchivedSpace),
    empty: SpaceId.parse(ids.empty),
  };
});

afterAll(async () => {
  await testDb.dispose();
});

type Place = Parameters<typeof locationInScope>[2]['roots'][number];

const read = async (root: Place, hideLocalOnly = true) => {
  const { places, nodes } = await listHierarchyInScope(testDb.db, fx.ctx, { roots: [root], hideLocalOnly });
  return { rootPath: places[0]?.path, nodes };
};

const outline = (nodes: readonly { kind: string; name: string }[]) => nodes.map((node) => `${node.kind}:${node.name}`);

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused');
}

describe('[core:mcp-hierarchy-scope] listHierarchyInScope', () => {
  it('[core:mcp-hierarchy-scope] workspace root: each space, then its folders each followed by its lists, then its top-level lists, by position; no archived, no "Local only", nothing from another workspace', async () => {
    const { rootPath, nodes } = await read({ kind: 'workspace' });

    expect(rootPath).toEqual([]);
    expect(outline(nodes)).toEqual([
      'space:Work',
      'folder:Projects',
      'list:Backlog',
      'folder:Research',
      'list:Readings',
      'folder:Empty folder',
      'list:Inbox',
      'list:Second box',
      'space:Empty',
    ]);
    const exposed = JSON.stringify(nodes);
    for (const hidden of [id.personal, id.diary, id.journal, id.archivedList, id.archivedFolder, id.inArchivedFolder, id.archivedSpace, id.inArchivedSpace, strangerSpace]) {
      expect(exposed).not.toContain(hidden);
    }
  });

  it('[core:mcp-hierarchy-scope] each node carries its place: a folder its space, a list its space and its folder (null at the top of the space)', async () => {
    const { nodes } = await read({ kind: 'workspace' });

    expect(nodes.find((node) => node.kind === 'folder' && node.name === 'Projects')).toEqual({ kind: 'folder', id: id.projects, name: 'Projects', spaceId: id.work, parentFolderId: null });
    expect(nodes.find((node) => node.kind === 'list' && node.name === 'Backlog')).toEqual({ kind: 'list', id: id.backlog, name: 'Backlog', spaceId: id.work, folderId: id.projects });
    expect(nodes.find((node) => node.kind === 'list' && node.name === 'Inbox')).toEqual({ kind: 'list', id: id.inbox, name: 'Inbox', spaceId: id.work, folderId: null });
  });

  it('[core:mcp-hierarchy-scope] without hiding "Local only" the space comes back with its folder and lists, still without the archived ones', async () => {
    const { nodes } = await read({ kind: 'workspace' }, false);

    expect(outline(nodes)).toEqual([
      'space:Work',
      'folder:Projects',
      'list:Backlog',
      'folder:Research',
      'list:Readings',
      'folder:Empty folder',
      'list:Inbox',
      'list:Second box',
      'space:Personal',
      'folder:Journal',
      'list:Records',
      'list:Loose ideas',
      'space:Empty',
    ]);
  });

  it('[core:mcp-hierarchy-scope] space root: the space and everything under it, with the space as the path', async () => {
    const { rootPath, nodes } = await read({ kind: 'space', id: id.work });

    expect(rootPath).toEqual(['Work']);
    expect(outline(nodes)).toEqual(['space:Work', 'folder:Projects', 'list:Backlog', 'folder:Research', 'list:Readings', 'folder:Empty folder', 'list:Inbox', 'list:Second box']);
    expect(outline((await read({ kind: 'space', id: id.empty })).nodes)).toEqual(['space:Empty']);
  });

  it('[core:mcp-hierarchy-scope] folder root: the tree starts at the folder, with its lists and without its space; the path has the ancestors by name', async () => {
    const { rootPath, nodes } = await read({ kind: 'folder', id: id.projects });

    expect(rootPath).toEqual(['Work', 'Projects']);
    expect(outline(nodes)).toEqual(['folder:Projects', 'list:Backlog']);
    expect(nodes[0]).toEqual({ kind: 'folder', id: id.projects, name: 'Projects', spaceId: id.work, parentFolderId: null });
  });

  it('[core:mcp-hierarchy-scope] list root: only the list, in a folder or at the top of the space; the path has the ancestors by name', async () => {
    const inFolder = await read({ kind: 'list', id: id.backlog });
    expect(inFolder.rootPath).toEqual(['Work', 'Projects', 'Backlog']);
    expect(outline(inFolder.nodes)).toEqual(['list:Backlog']);

    const atTop = await read({ kind: 'list', id: id.inbox });
    expect(atTop.rootPath).toEqual(['Work', 'Inbox']);
    expect(atTop.nodes).toEqual([{ kind: 'list', id: id.inbox, name: 'Inbox', spaceId: id.work, folderId: null }]);
  });

  it('[core:mcp-hierarchy-scope] a root in the "Local only" space shows nothing while it is hidden, and the root itself comes back when it is not', async () => {
    for (const root of [{ kind: 'space', id: id.personal }, { kind: 'folder', id: id.diary }, { kind: 'list', id: id.journal }] as const) {
      expect((await read(root)).nodes, root.kind).toEqual([]);
    }
    expect(outline((await read({ kind: 'space', id: id.personal }, false)).nodes)).toEqual(['space:Personal', 'folder:Journal', 'list:Records', 'list:Loose ideas']);
    expect(outline((await read({ kind: 'folder', id: id.diary }, false)).nodes)).toEqual(['folder:Journal', 'list:Records']);
    expect(outline((await read({ kind: 'list', id: id.journal }, false)).nodes)).toEqual(['list:Records']);
  });

  it('[core:mcp-hierarchy-scope] a root that is archived, inside something archived or does not exist shows nothing, and a root that no longer exists has no path', async () => {
    for (const root of [
      { kind: 'list', id: id.archivedList },
      { kind: 'list', id: id.inArchivedFolder },
      { kind: 'folder', id: id.archivedFolder },
      { kind: 'list', id: id.inArchivedSpace },
      { kind: 'space', id: id.archivedSpace },
    ] as const) {
      expect((await read(root)).nodes, `${root.kind} ${root.id}`).toEqual([]);
    }
    for (const root of [{ kind: 'space', id: SpaceId.parse(randomUUID()) }, { kind: 'folder', id: FolderId.parse(randomUUID()) }, { kind: 'list', id: ListId.parse(randomUUID()) }, { kind: 'space', id: strangerSpace }] as const) {
      expect(await read(root), root.kind).toEqual({ rootPath: [], nodes: [] });
    }
    expect((await read({ kind: 'list', id: id.archivedList })).rootPath).toEqual(['Work', 'Projects', 'Archived list']);
  });

  it('[core:mcp-hierarchy-scope] several places: the tree of each one, in sidebar order, each with its own path', async () => {
    const { places, nodes } = await listHierarchyInScope(testDb.db, fx.ctx, { roots: [{ kind: 'list', id: id.inbox }, { kind: 'folder', id: id.projects }], hideLocalOnly: true });

    expect(places).toEqual([
      { kind: 'list', id: id.inbox, path: ['Work', 'Inbox'] },
      { kind: 'folder', id: id.projects, path: ['Work', 'Projects'] },
    ]);
    expect(outline(nodes)).toEqual(['folder:Projects', 'list:Backlog', 'list:Inbox']);
  });

  it('[core:mcp-hierarchy-scope] an actor that is not of the workspace is refused', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace of the hierarchy');
    expect(await failureOf(listHierarchyInScope(testDb.db, { workspaceId: fx.workspaceId, actorId: other.actorId }, { roots: [{ kind: 'workspace' }], hideLocalOnly: true }))).toMatchObject({ kind: 'forbidden' });
  });
});

describe('[core:mcp-hierarchy-scope] locationInScope', () => {
  const inScope = (scope: Parameters<typeof locationInScope>[2], location: Parameters<typeof locationInScope>[3]) =>
    inTransaction(testDb.db, (tx) => locationInScope(tx, WorkspaceId.parse(fx.workspaceId), scope, location));

  it('[core:mcp-hierarchy-scope] a place is visible when it exists, nothing above it is archived, it is not in a hidden "Local only" space and the root reaches it', async () => {
    const everything = { roots: [{ kind: 'workspace' }], hideLocalOnly: true } as const;
    expect(await inScope(everything, { kind: 'space', id: id.work })).toBe(true);
    expect(await inScope(everything, { kind: 'folder', id: id.projects })).toBe(true);
    expect(await inScope(everything, { kind: 'list', id: id.backlog })).toBe(true);
    expect(await inScope(everything, { kind: 'list', id: id.inbox })).toBe(true);

    expect(await inScope({ roots: [{ kind: 'space', id: id.work }], hideLocalOnly: true }, { kind: 'folder', id: id.projects })).toBe(true);
    expect(await inScope({ roots: [{ kind: 'folder', id: id.projects }], hideLocalOnly: true }, { kind: 'list', id: id.backlog })).toBe(true);
    expect(await inScope({ roots: [{ kind: 'list', id: id.backlog }], hideLocalOnly: true }, { kind: 'list', id: id.backlog })).toBe(true);
  });

  it('[core:mcp-hierarchy-scope] a place outside the root, archived, in a hidden "Local only" space or from another workspace is not visible', async () => {
    const everything = { roots: [{ kind: 'workspace' }], hideLocalOnly: true } as const;
    expect(await inScope({ roots: [{ kind: 'space', id: id.work }], hideLocalOnly: true }, { kind: 'space', id: id.personal })).toBe(false);
    expect(await inScope({ roots: [{ kind: 'folder', id: id.projects }], hideLocalOnly: true }, { kind: 'space', id: id.work })).toBe(false);
    expect(await inScope({ roots: [{ kind: 'folder', id: id.projects }], hideLocalOnly: true }, { kind: 'folder', id: id.research })).toBe(false);
    expect(await inScope({ roots: [{ kind: 'folder', id: id.projects }], hideLocalOnly: true }, { kind: 'list', id: id.inbox })).toBe(false);
    expect(await inScope({ roots: [{ kind: 'list', id: id.backlog }], hideLocalOnly: true }, { kind: 'folder', id: id.projects })).toBe(false);
    expect(await inScope({ roots: [{ kind: 'list', id: id.backlog }], hideLocalOnly: true }, { kind: 'list', id: id.readings })).toBe(false);
    for (const location of [{ kind: 'list', id: id.archivedList }, { kind: 'list', id: id.inArchivedFolder }, { kind: 'folder', id: id.archivedFolder }, { kind: 'space', id: id.archivedSpace }] as const) {
      expect(await inScope(everything, location), `${location.kind} ${location.id}`).toBe(false);
    }
    for (const location of [{ kind: 'space', id: id.personal }, { kind: 'folder', id: id.diary }, { kind: 'list', id: id.journal }] as const) {
      expect(await inScope(everything, location), location.kind).toBe(false);
      expect(await inScope({ roots: [{ kind: 'workspace' }], hideLocalOnly: false }, location), location.kind).toBe(true);
    }
    expect(await inScope(everything, { kind: 'space', id: strangerSpace })).toBe(false);
    expect(await inScope(everything, { kind: 'list', id: ListId.parse(randomUUID()) })).toBe(false);
  });
});

describe('[core:mcp-hierarchy-scope] rootPathNames', () => {
  it('[core:mcp-hierarchy-scope] the workspace has no path, and a space, folder or list has the names from the top', async () => {
    const path = (root: Parameters<typeof rootPathNames>[2], hideLocalOnly = true) => inTransaction(testDb.db, (tx) => rootPathNames(tx, WorkspaceId.parse(fx.workspaceId), root, hideLocalOnly));

    expect(await path({ kind: 'workspace' })).toEqual([]);
    expect(await path({ kind: 'space', id: id.work })).toEqual(['Work']);
    expect(await path({ kind: 'folder', id: id.research })).toEqual(['Work', 'Research']);
    expect(await path({ kind: 'list', id: id.readings })).toEqual(['Work', 'Research', 'Readings']);
    expect(await path({ kind: 'list', id: id.inbox })).toEqual(['Work', 'Inbox']);
    expect(await path({ kind: 'space', id: SpaceId.parse(randomUUID()) })).toEqual([]);
    expect(await path({ kind: 'folder', id: FolderId.parse(randomUUID()) })).toEqual([]);
    expect(await path({ kind: 'list', id: ListId.parse(randomUUID()) })).toEqual([]);
  });

  it('[core:mcp-hierarchy-scope] a root in a "Local only" space has no path while it is hidden: the name of the space, folder and list never leaves; not hiding, the names are there', async () => {
    const path = (root: Parameters<typeof rootPathNames>[2], hideLocalOnly: boolean) => inTransaction(testDb.db, (tx) => rootPathNames(tx, WorkspaceId.parse(fx.workspaceId), root, hideLocalOnly));
    const roots = [
      [{ kind: 'space', id: id.personal }, ['Personal']],
      [{ kind: 'folder', id: id.diary }, ['Personal', 'Journal']],
      [{ kind: 'list', id: id.journal }, ['Personal', 'Journal', 'Records']],
    ] as const;

    for (const [root, names] of roots) {
      expect(await path(root, true), root.kind).toEqual([]);
      expect(await path(root, false), root.kind).toEqual(names);
    }
  });

  it('[core:mcp-hierarchy-scope] the hierarchy of a root in a "Local only" space comes with no nodes and no path', async () => {
    for (const root of [{ kind: 'space', id: id.personal }, { kind: 'folder', id: id.diary }, { kind: 'list', id: id.journal }] as const) {
      expect(await read(root), root.kind).toEqual({ rootPath: [], nodes: [] });
    }
    expect((await read({ kind: 'list', id: id.journal }, false)).rootPath).toEqual(['Personal', 'Journal', 'Records']);
  });
});

describe('[core:mcp-hierarchy-scope] getListPath', () => {
  it('[core:mcp-hierarchy-scope] the list with its space and folder by names, and a list at the top of the space has no folder', async () => {
    expect(await getListPath(testDb.db, fx.ctx, id.backlog)).toEqual({
      list: { id: id.backlog, name: 'Backlog' },
      space: { id: id.work, name: 'Work' },
      folders: [{ id: id.projects, name: 'Projects' }],
    });
    expect(await getListPath(testDb.db, fx.ctx, id.inbox)).toEqual({
      list: { id: id.inbox, name: 'Inbox' },
      space: { id: id.work, name: 'Work' },
      folders: [],
    });
  });

  it('[core:mcp-hierarchy-scope] a list that is archived, inside an archived folder or space, from another workspace, does not exist or is not a UUID is not_found', async () => {
    const notFound = { kind: 'not_found', resource: 'list' };
    for (const listId of [id.archivedList, id.inArchivedFolder, id.inArchivedSpace, randomUUID(), 'not-a-uuid']) {
      expect(await failureOf(getListPath(testDb.db, fx.ctx, listId)), listId).toEqual(notFound);
    }
    const other = await createCoreFixture(testDb.db, 'Foreign workspace of the list');
    expect(await failureOf(getListPath(testDb.db, other.ctx, id.backlog))).toEqual(notFound);
  });
});
