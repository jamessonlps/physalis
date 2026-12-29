import { ConnectionPlace, FolderId, ListId, McpHierarchyNode, notFound, SpaceId, type AgentRoot, type DocLocation, type ExecutionContextInput, type WorkspaceId } from '@physalis/contracts';
import { folders, lists, spaces, type Database } from '@physalis/db';
import { and, asc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { DomainFailure, parseContext, type ReadScope } from '../../../shared/domain/index.ts';
import {
  assertActorInWorkspace,
  assertListInReadScope,
  folderInScope,
  folderPathArchived,
  folderPathNames,
  inTransaction,
  listInScope,
  readTokenScope,
  scopeFromSource,
  spaceInScope,
  type ReadScopeSource,
  type Transaction,
} from '../../../shared/persistence/index.ts';
import type { ListPath, ScopedHierarchy } from '../domain/results.ts';

const Uuid = z.uuid();

const never = sql`false`;

type Only = DocLocation | null;

const only = (target: Only, kind: DocLocation['kind'], column: SQL): SQL | undefined => {
  if (target === null) return undefined;
  return target.kind === kind ? sql`${column} = ${target.id}::uuid` : never;
};

async function visibleNodes(tx: Transaction, workspaceId: WorkspaceId, scope: ReadScope, target: Only) {
  const spaceRows = await tx
    .select({ id: spaces.id, name: spaces.name })
    .from(spaces)
    .where(and(spaceInScope(workspaceId, scope), only(target, 'space', sql`${spaces.id}`)))
    .orderBy(asc(spaces.position), asc(spaces.id));
  const folderRows = await tx
    .select({ id: folders.id, name: folders.name, spaceId: folders.spaceId, parentFolderId: folders.parentFolderId })
    .from(folders)
    .innerJoin(spaces, and(eq(spaces.workspaceId, folders.workspaceId), eq(spaces.id, folders.spaceId)))
    .where(and(folderInScope(workspaceId, scope), only(target, 'folder', sql`${folders.id}`)))
    .orderBy(asc(folders.position), asc(folders.id));
  const listRows = await tx
    .select({ id: lists.id, name: lists.name, spaceId: lists.spaceId, folderId: lists.folderId })
    .from(lists)
    .innerJoin(spaces, and(eq(spaces.workspaceId, lists.workspaceId), eq(spaces.id, lists.spaceId)))
    .leftJoin(folders, and(eq(folders.workspaceId, lists.workspaceId), eq(folders.id, lists.folderId)))
    .where(and(listInScope(workspaceId, scope), only(target, 'list', sql`${lists.id}`)))
    .orderBy(asc(lists.position), asc(lists.id));
  return { spaceRows, folderRows, listRows };
}

function pushTo<Value>(map: Map<string, Value[]>, key: string, value: Value): void {
  const current = map.get(key);
  if (current === undefined) map.set(key, [value]);
  else current.push(value);
}

export async function placesWithPaths(tx: Transaction, workspaceId: WorkspaceId, roots: readonly AgentRoot[], hideLocalOnly: boolean): Promise<ConnectionPlace[]> {
  const places: ConnectionPlace[] = [];
  for (const root of roots) places.push(ConnectionPlace.parse({ ...root, path: await rootPathNames(tx, workspaceId, root, hideLocalOnly) }));
  return places;
}

export async function rootPathNames(tx: Transaction, workspaceId: WorkspaceId, root: AgentRoot, hideLocalOnly: boolean): Promise<string[]> {
  if (root.kind === 'workspace') return [];
  const hidden = (policy: string | undefined): boolean => hideLocalOnly && policy === 'local_only';
  if (root.kind === 'space') {
    const [space] = await tx.select({ name: spaces.name, policy: spaces.aiPolicy }).from(spaces).where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, root.id)));
    return space === undefined || hidden(space.policy) ? [] : [space.name];
  }
  if (root.kind === 'folder') {
    const [row] = await tx
      .select({ space: spaces.name, folders: folderPathNames(folders.pathIds), policy: spaces.aiPolicy })
      .from(folders)
      .innerJoin(spaces, and(eq(spaces.workspaceId, folders.workspaceId), eq(spaces.id, folders.spaceId)))
      .where(and(eq(folders.workspaceId, workspaceId), eq(folders.id, root.id)));
    return row === undefined || hidden(row.policy) ? [] : [row.space, ...Names.parse(row.folders)];
  }
  const [row] = await tx
    .select({ space: spaces.name, folders: folderPathNames(folders.pathIds), list: lists.name, policy: spaces.aiPolicy })
    .from(lists)
    .innerJoin(spaces, and(eq(spaces.workspaceId, lists.workspaceId), eq(spaces.id, lists.spaceId)))
    .leftJoin(folders, and(eq(folders.workspaceId, lists.workspaceId), eq(folders.id, lists.folderId)))
    .where(and(eq(lists.workspaceId, workspaceId), eq(lists.id, root.id)));
  if (row === undefined || hidden(row.policy)) return [];
  return [row.space, ...Names.parse(row.folders), row.list];
}

const Names = z.array(z.string());

export async function listHierarchyInScope(db: Database, context: ExecutionContextInput, source: ReadScopeSource): Promise<ScopedHierarchy> {
  const ctx = parseContext(context);
  return inTransaction(db, async (tx) => {
    await assertActorInWorkspace(tx, ctx);
    const scope = await scopeFromSource(source, tx, ctx);
    const nodes = await hierarchyNodesInScope(tx, ctx.workspaceId, scope);
    return { places: await placesWithPaths(tx, ctx.workspaceId, scope.roots, scope.hideLocalOnly), nodes };
  });
}

export async function hierarchyNodesInScope(tx: Transaction, workspaceId: WorkspaceId, scope: ReadScope): Promise<McpHierarchyNode[]> {
  const { spaceRows, folderRows, listRows } = await visibleNodes(tx, workspaceId, scope, null);
  const shownFolders = new Set(folderRows.map((folder) => folder.id));
  const shownParent = (folder: (typeof folderRows)[number]): string | null =>
    folder.parentFolderId !== null && shownFolders.has(folder.parentFolderId) ? folder.parentFolderId : null;
  const foldersByParent = new Map<string, typeof folderRows>();
  for (const folder of folderRows) pushTo(foldersByParent, shownParent(folder) ?? `space:${folder.spaceId}`, folder);
  const listsByFolder = new Map<string, typeof listRows>();
  const listsBySpace = new Map<string, typeof listRows>();
  for (const list of listRows) {
    if (list.folderId === null) pushTo(listsBySpace, list.spaceId, list);
    else pushTo(listsByFolder, list.folderId, list);
  }
  const listNode = (list: (typeof listRows)[number]) => ({ kind: 'list', id: list.id, name: list.name, spaceId: list.spaceId, folderId: list.folderId });
  const nodes: unknown[] = [];
  const emitFolder = (folder: (typeof folderRows)[number]): void => {
    nodes.push({ kind: 'folder', id: folder.id, name: folder.name, spaceId: folder.spaceId, parentFolderId: shownParent(folder) });
    for (const child of foldersByParent.get(folder.id) ?? []) emitFolder(child);
    for (const list of listsByFolder.get(folder.id) ?? []) nodes.push(listNode(list));
  };
  for (const space of spaceRows) {
    nodes.push({ kind: 'space', id: space.id, name: space.name });
    for (const folder of foldersByParent.get(`space:${space.id}`) ?? []) emitFolder(folder);
    for (const list of listsBySpace.get(space.id) ?? []) nodes.push(listNode(list));
  }
  const shownSpaces = new Set(spaceRows.map((space) => space.id));
  for (const folder of folderRows) if (!shownSpaces.has(folder.spaceId) && shownParent(folder) === null) emitFolder(folder);
  for (const list of listRows) {
    if (!shownSpaces.has(list.spaceId) && (list.folderId === null || !shownFolders.has(list.folderId))) nodes.push(listNode(list));
  }
  return McpHierarchyNode.array().parse(nodes);
}

export async function locationInScope(tx: Transaction, workspaceId: WorkspaceId, scope: ReadScope, location: DocLocation): Promise<boolean> {
  const { spaceRows, folderRows, listRows } = await visibleNodes(tx, workspaceId, scope, location);
  return spaceRows.length + folderRows.length + listRows.length > 0;
}

const ListPathRow = z.object({
  listId: z.uuid(),
  listName: z.string(),
  spaceId: z.uuid(),
  spaceName: z.string(),
  folderIds: z.array(z.uuid()),
  folderNames: z.array(z.string()),
});

function foldersBelowPlaces(roots: readonly AgentRoot[], listId: string, folders: readonly { readonly id: FolderId; readonly name: string }[]) {
  if (roots.some((root) => root.kind === 'list' && root.id === listId)) return [];
  const index = folders.findIndex((folder) => roots.some((root) => root.kind === 'folder' && root.id === folder.id));
  return index < 0 ? [...folders] : folders.slice(index);
}

export async function getListPath(db: Database, context: ExecutionContextInput, listId: string): Promise<ListPath> {
  const ctx = parseContext(context);
  return inTransaction(db, async (tx) => {
    await assertActorInWorkspace(tx, ctx);
    const scope = await readTokenScope(tx, ctx);
    const id = Uuid.safeParse(listId);
    if (!id.success) throw new DomainFailure(notFound('list'));
    await assertListInReadScope(tx, ctx.workspaceId, scope, id.data);
    const [row] = await tx
      .select({
        listId: lists.id,
        listName: lists.name,
        spaceId: spaces.id,
        spaceName: spaces.name,
        folderIds: sql<string[]>`coalesce(${folders.pathIds}, '{}'::uuid[])`,
        folderNames: folderPathNames(folders.pathIds),
      })
      .from(lists)
      .innerJoin(spaces, and(eq(spaces.workspaceId, lists.workspaceId), eq(spaces.id, lists.spaceId)))
      .leftJoin(folders, and(eq(folders.workspaceId, lists.workspaceId), eq(folders.id, lists.folderId)))
      .where(
        and(
          eq(lists.workspaceId, ctx.workspaceId),
          eq(lists.id, id.data),
          isNull(lists.archivedAt),
          isNull(spaces.archivedAt),
          sql`not ${folderPathArchived(folders.pathIds)}`,
        ),
      );
    if (row === undefined) throw new DomainFailure(notFound('list'));
    const path = ListPathRow.parse(row);
    const pathFolders = path.folderIds.map((folderId, index) => ({ id: FolderId.parse(folderId), name: z.string().parse(path.folderNames[index]) }));
    return {
      list: { id: ListId.parse(path.listId), name: path.listName },
      space: { id: SpaceId.parse(path.spaceId), name: path.spaceName },
      folders: scope === null ? pathFolders : foldersBelowPlaces(scope.roots, path.listId, pathFolders),
    };
  });
}
