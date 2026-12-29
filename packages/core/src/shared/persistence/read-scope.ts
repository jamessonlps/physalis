import { AgentRoot, forbidden, notFound, type ExecutionContext, type WorkspaceId } from '@physalis/contracts';
import { connectionPlaces, connections, docs, folders, items, lists, spaces, tasks } from '@physalis/db';
import { and, asc, eq, inArray, isNull, ne, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { rootFromContainers } from '../domain/agent-scope.ts';
import { DomainFailure } from '../domain/errors.ts';
import { WHOLE_WORKSPACE, type ReadScope } from '../domain/read-scope.ts';
import { folderPathArchived, pathReaches } from './folder-path.ts';
import type { Transaction } from './transaction.ts';

const NEVER = sql`false`;

export interface ScopedPlace {
  readonly spaceId: SQLWrapper;
  readonly spaceArchivedAt: SQLWrapper;
  readonly spacePolicy: SQLWrapper;
  readonly folderPath: SQLWrapper | null;
  readonly folderPathArchived: SQLWrapper | null;
  readonly listId: SQLWrapper | null;
  readonly listArchivedAt: SQLWrapper | null;
}

type ContainerRoot = Exclude<AgentRoot, { readonly kind: 'workspace' }>;

function rootReaches(root: ContainerRoot, place: ScopedPlace): SQL {
  switch (root.kind) {
    case 'space':
      return eq(place.spaceId, root.id);
    case 'folder':
      return place.folderPath === null ? NEVER : pathReaches(place.folderPath, root.id);
    case 'list':
      return place.listId === null ? NEVER : eq(place.listId, root.id);
  }
}

function localOnlyHidden(scope: ReadScope, place: ScopedPlace): SQL | undefined {
  return scope.hideLocalOnly ? ne(place.spacePolicy, 'local_only') : undefined;
}

function nothingArchivedAbove(place: ScopedPlace): SQL | undefined {
  return and(
    isNull(place.spaceArchivedAt),
    place.folderPathArchived === null ? undefined : sql`not ${place.folderPathArchived}`,
    place.listArchivedAt === null ? undefined : isNull(place.listArchivedAt),
  );
}

function rootsReach(roots: readonly AgentRoot[], place: ScopedPlace): SQL | undefined {
  const containers: ContainerRoot[] = [];
  for (const root of roots) {
    if (root.kind === 'workspace') return undefined;
    containers.push(root);
  }
  if (containers.length === 0) return NEVER;
  return or(...containers.map((root) => rootReaches(root, place)));
}

export function placeInScope(scope: ReadScope, place: ScopedPlace): SQL | undefined {
  return and(nothingArchivedAbove(place), localOnlyHidden(scope, place), rootsReach(scope.roots, place));
}

export function rootOnly(scope: ReadScope): ReadScope {
  return { roots: scope.roots, hideLocalOnly: false };
}

const SPACE_PLACE: ScopedPlace = {
  spaceId: spaces.id,
  spaceArchivedAt: spaces.archivedAt,
  spacePolicy: spaces.aiPolicy,
  folderPath: null,
  folderPathArchived: null,
  listId: null,
  listArchivedAt: null,
};

const FOLDER_PLACE: ScopedPlace = {
  spaceId: folders.spaceId,
  spaceArchivedAt: spaces.archivedAt,
  spacePolicy: spaces.aiPolicy,
  folderPath: folders.pathIds,
  folderPathArchived: folderPathArchived(folders.pathIds),
  listId: null,
  listArchivedAt: null,
};

const LIST_PLACE: ScopedPlace = {
  spaceId: spaces.id,
  spaceArchivedAt: spaces.archivedAt,
  spacePolicy: spaces.aiPolicy,
  folderPath: folders.pathIds,
  folderPathArchived: folderPathArchived(folders.pathIds),
  listId: lists.id,
  listArchivedAt: lists.archivedAt,
};

export function spaceInScope(workspaceId: WorkspaceId, scope: ReadScope): SQL | undefined {
  return and(eq(spaces.workspaceId, workspaceId), placeInScope(scope, SPACE_PLACE));
}

export function folderInScope(workspaceId: WorkspaceId, scope: ReadScope): SQL | undefined {
  return and(eq(folders.workspaceId, workspaceId), placeInScope(scope, FOLDER_PLACE));
}

export function listInScope(workspaceId: WorkspaceId, scope: ReadScope): SQL | undefined {
  return and(eq(lists.workspaceId, workspaceId), placeInScope(scope, LIST_PLACE));
}

export async function listIdsInScope(tx: Transaction, workspaceId: WorkspaceId, scope: ReadScope, listIds: readonly string[]): Promise<ReadonlySet<string>> {
  const rows = await tx
    .select({ id: lists.id })
    .from(lists)
    .innerJoin(spaces, and(eq(spaces.workspaceId, lists.workspaceId), eq(spaces.id, lists.spaceId)))
    .leftJoin(folders, and(eq(folders.workspaceId, lists.workspaceId), eq(folders.id, lists.folderId)))
    .where(and(inArray(lists.id, [...listIds]), listInScope(workspaceId, scope)));
  return new Set(rows.map((row) => row.id));
}

export function taskInScope(workspaceId: string, scope: ReadScope | null): SQL | undefined {
  if (scope === null) return undefined;
  const place: ScopedPlace = {
    spaceId: sql`scope_space.id`,
    spaceArchivedAt: sql`scope_space.archived_at`,
    spacePolicy: sql`scope_space.ai_policy`,
    folderPath: sql`scope_folder.path_ids`,
    folderPathArchived: folderPathArchived(sql`scope_folder.path_ids`),
    listId: sql`scope_list.id`,
    listArchivedAt: sql`scope_list.archived_at`,
  };
  return sql`exists (
    select 1 from lists scope_list
    join spaces scope_space on scope_space.workspace_id = scope_list.workspace_id and scope_space.id = scope_list.space_id
    left join folders scope_folder on scope_folder.workspace_id = scope_list.workspace_id and scope_folder.id = scope_list.folder_id
    where ${and(sql`scope_list.workspace_id = ${workspaceId}::uuid and scope_list.id = ${tasks.listId}`, placeInScope(scope, place))})`;
}

export function docInScope(workspaceId: string, scope: ReadScope | null): SQL | undefined {
  if (scope === null) return undefined;
  const place: ScopedPlace = {
    spaceId: sql`scope_space.id`,
    spaceArchivedAt: sql`scope_space.archived_at`,
    spacePolicy: sql`scope_space.ai_policy`,
    folderPath: sql`scope_folder.path_ids`,
    folderPathArchived: folderPathArchived(sql`scope_folder.path_ids`),
    listId: docs.listId,
    listArchivedAt: sql`scope_list.archived_at`,
  };
  return sql`exists (
    select 1 from spaces scope_space
    left join lists scope_list on scope_list.workspace_id = ${docs.workspaceId} and scope_list.id = ${docs.listId}
    left join folders scope_folder on scope_folder.workspace_id = ${docs.workspaceId} and scope_folder.id = coalesce(${docs.folderId}, scope_list.folder_id)
    where ${and(
      sql`scope_space.workspace_id = ${workspaceId}::uuid and scope_space.id = coalesce(${docs.spaceId}, scope_folder.space_id, scope_list.space_id)`,
      placeInScope(scope, place),
    )})`;
}

const NEVER_ARCHIVED = sql`null::timestamptz`;

const NEVER_ARCHIVED_PATH = sql`false`;

export function docInReach(workspaceId: string, scope: ReadScope): SQL {
  const place: ScopedPlace = {
    spaceId: sql`scope_space.id`,
    spaceArchivedAt: NEVER_ARCHIVED,
    spacePolicy: sql`scope_space.ai_policy`,
    folderPath: sql`scope_folder.path_ids`,
    folderPathArchived: NEVER_ARCHIVED_PATH,
    listId: docs.listId,
    listArchivedAt: NEVER_ARCHIVED,
  };
  return sql`exists (
    select 1 from spaces scope_space
    left join lists scope_list on scope_list.workspace_id = ${docs.workspaceId} and scope_list.id = ${docs.listId}
    left join folders scope_folder on scope_folder.workspace_id = ${docs.workspaceId} and scope_folder.id = coalesce(${docs.folderId}, scope_list.folder_id)
    where ${and(
      sql`scope_space.workspace_id = ${workspaceId}::uuid and scope_space.id = coalesce(${docs.spaceId}, scope_folder.space_id, scope_list.space_id)`,
      placeInScope(scope, place),
    )})`;
}

export async function connectionPlaceRoots(tx: Transaction, workspaceId: WorkspaceId, connectionId: string): Promise<AgentRoot[]> {
  const rows = await tx
    .select({ spaceId: connectionPlaces.spaceId, folderId: connectionPlaces.folderId, listId: connectionPlaces.listId })
    .from(connectionPlaces)
    .where(and(eq(connectionPlaces.workspaceId, workspaceId), eq(connectionPlaces.connectionId, connectionId)))
    .orderBy(asc(connectionPlaces.position));
  return rows.map((row) => AgentRoot.parse(rootFromContainers(row)));
}

export async function readTokenScope(tx: Transaction, ctx: ExecutionContext): Promise<ReadScope | null> {
  if (ctx.tokenId === undefined) return null;
  const [row] = await tx
    .select({ id: connections.id })
    .from(connections)
    .where(and(eq(connections.workspaceId, ctx.workspaceId), eq(connections.id, ctx.tokenId), eq(connections.agentActorId, ctx.actorId)));
  if (row === undefined) throw new DomainFailure(forbidden());
  return { roots: await connectionPlaceRoots(tx, ctx.workspaceId, row.id), hideLocalOnly: true };
}

export const PERSON_READ_SCOPE: ReadScope = { roots: WHOLE_WORKSPACE, hideLocalOnly: false };

export async function readReaderScope(tx: Transaction, ctx: ExecutionContext): Promise<ReadScope> {
  return (await readTokenScope(tx, ctx)) ?? PERSON_READ_SCOPE;
}

export type ReadScopeSource = ReadScope | ((tx: Transaction, ctx: ExecutionContext) => Promise<ReadScope>);

export async function scopeFromSource(source: ReadScopeSource, tx: Transaction, ctx: ExecutionContext): Promise<ReadScope> {
  return typeof source === 'function' ? source(tx, ctx) : source;
}

export async function admittedTaskIds(tx: Transaction, workspaceId: WorkspaceId, scope: ReadScope, taskIds: readonly string[]): Promise<ReadonlySet<string>> {
  const rows = await tx
    .select({ id: items.id })
    .from(items)
    .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .where(and(eq(items.workspaceId, workspaceId), isNull(items.deletedAt), inArray(items.id, [...taskIds]), taskInScope(workspaceId, scope)));
  return new Set(rows.map((row) => row.id));
}

export async function assertTasksInScope(tx: Transaction, workspaceId: WorkspaceId, scope: ReadScope, taskIds: readonly string[]): Promise<void> {
  const admitted = await admittedTaskIds(tx, workspaceId, scope, taskIds);
  if (taskIds.some((id) => !admitted.has(id.toLowerCase()))) throw new DomainFailure(notFound('task'));
}

export async function assertTaskInReadScope(tx: Transaction, workspaceId: WorkspaceId, scope: ReadScope | null, taskId: string): Promise<void> {
  if (scope === null) return;
  await assertTasksInScope(tx, workspaceId, scope, [taskId]);
}

export async function assertListInReadScope(tx: Transaction, workspaceId: WorkspaceId, scope: ReadScope | null, listId: string): Promise<void> {
  if (scope === null) return;
  const visible = await listIdsInScope(tx, workspaceId, scope, [listId]);
  if (!visible.has(listId.toLowerCase())) throw new DomainFailure(notFound('list'));
}

export async function tasksInReadScope(tx: Transaction, workspaceId: WorkspaceId, scope: ReadScope | null, taskIds: readonly string[]): Promise<ReadonlySet<string> | null> {
  if (scope === null) return null;
  if (taskIds.length === 0) return new Set();
  return admittedTaskIds(tx, workspaceId, scope, taskIds);
}
