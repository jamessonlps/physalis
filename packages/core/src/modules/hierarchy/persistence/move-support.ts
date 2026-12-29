import { AiPolicy, notFound, type DocLocation, type ExecutionContext, type WorkspaceId } from '@physalis/contracts';
import { docs, folders, items, lists, spaces, tasks } from '@physalis/db';
import { and, asc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { DomainFailure, type TargetChain } from '../../../shared/domain/index.ts';
import { chainFrom, folderPathArchived, type IndexingQueue, type Transaction } from '../../../shared/persistence/index.ts';

export interface StructureMoveWriter {
  readonly ctx: ExecutionContext;
  readonly traceId: string | null;
  readonly indexing: IndexingQueue | null;
}

export interface MoveChains {
  readonly origin: TargetChain;
  readonly destination: TargetChain;
}

export interface StructureMoveOutcome<Snapshot> {
  readonly before: Snapshot;
  readonly after: Snapshot;
  readonly changed: boolean;
  readonly chains: MoveChains;
}

export interface SpacePolicies {
  readonly from: AiPolicy;
  readonly to: AiPolicy;
}

const PolicyRow = z.object({ id: z.uuid(), aiPolicy: AiPolicy });

export async function lockSpacePolicies(tx: Transaction, workspaceId: WorkspaceId, fromSpaceId: string, toSpaceId: string): Promise<SpacePolicies> {
  const rows = await tx
    .select({ id: spaces.id, aiPolicy: spaces.aiPolicy })
    .from(spaces)
    .where(and(eq(spaces.workspaceId, workspaceId), inArray(spaces.id, [fromSpaceId, toSpaceId])))
    .orderBy(asc(spaces.id))
    .for('share');
  const policies = new Map(rows.map((row) => PolicyRow.parse(row)).map((row) => [row.id, row.aiPolicy]));
  return { from: AiPolicy.parse(policies.get(fromSpaceId)), to: AiPolicy.parse(policies.get(toSpaceId)) };
}

const PlaceRow = z.object({ spaceId: z.uuid(), pathIds: z.array(z.uuid()) });

export async function locateActivePlace(
  tx: Transaction,
  workspaceId: WorkspaceId,
  place: DocLocation,
  resource: 'doc' | null = null,
): Promise<TargetChain> {
  const missing = () => new DomainFailure(notFound(resource ?? place.kind));
  switch (place.kind) {
    case 'space': {
      const [row] = await tx
        .select({ id: spaces.id })
        .from(spaces)
        .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, place.id), isNull(spaces.archivedAt)));
      if (row === undefined) throw missing();
      return chainFrom(row.id, null, null);
    }
    case 'folder': {
      const [row] = await tx
        .select({ spaceId: folders.spaceId, pathIds: folders.pathIds })
        .from(folders)
        .where(and(eq(folders.workspaceId, workspaceId), eq(folders.id, place.id), sql`not ${folderPathArchived(folders.pathIds)}`));
      if (row === undefined) throw missing();
      const located = PlaceRow.parse(row);
      return chainFrom(located.spaceId, located.pathIds, null);
    }
    case 'list': {
      const [row] = await tx
        .select({ spaceId: lists.spaceId, pathIds: sql<string[]>`coalesce(${folders.pathIds}, '{}'::uuid[])` })
        .from(lists)
        .leftJoin(folders, and(eq(folders.workspaceId, lists.workspaceId), eq(folders.id, lists.folderId)))
        .where(and(eq(lists.workspaceId, workspaceId), eq(lists.id, place.id), isNull(lists.archivedAt), sql`not ${folderPathArchived(folders.pathIds)}`));
      if (row === undefined) throw missing();
      const located = PlaceRow.parse(row);
      return chainFrom(located.spaceId, located.pathIds, place.id);
    }
  }
}

export interface ReindexContainer {
  readonly kind: 'space' | 'folder' | 'list';
  readonly id: string;
}

function listsUnder(workspaceId: WorkspaceId, container: ReindexContainer): SQL {
  switch (container.kind) {
    case 'space':
      return sql`select l.id from lists l where l.workspace_id = ${workspaceId}::uuid and l.space_id = ${container.id}::uuid`;
    case 'folder':
      return sql`select l.id from lists l join folders f on f.workspace_id = l.workspace_id and f.id = l.folder_id
        where l.workspace_id = ${workspaceId}::uuid and f.path_ids @> array[${container.id}::uuid]`;
    case 'list':
      return sql`select ${container.id}::uuid`;
  }
}

const ItemIdRow = z.object({ id: z.uuid() });

export async function liveTasksUnder(tx: Transaction, workspaceId: WorkspaceId, container: ReindexContainer): Promise<string[]> {
  const rows = await tx
    .select({ id: tasks.itemId })
    .from(tasks)
    .innerJoin(items, and(eq(items.workspaceId, tasks.workspaceId), eq(items.id, tasks.itemId)))
    .where(and(eq(tasks.workspaceId, workspaceId), isNull(items.archivedAt), isNull(items.deletedAt), sql`${tasks.listId} in (${listsUnder(workspaceId, container)})`))
    .orderBy(asc(tasks.itemId));
  return rows.map((row) => ItemIdRow.parse(row).id);
}

export async function liveDocsUnder(tx: Transaction, workspaceId: WorkspaceId, container: ReindexContainer & { readonly kind: 'folder' | 'list' }): Promise<string[]> {
  const inFolders =
    container.kind === 'folder'
      ? sql`${docs.folderId} in (select f.id from folders f where f.workspace_id = ${workspaceId}::uuid and f.path_ids @> array[${container.id}::uuid])`
      : sql`false`;
  const rows = await tx
    .select({ id: docs.itemId })
    .from(docs)
    .innerJoin(items, and(eq(items.workspaceId, docs.workspaceId), eq(items.id, docs.itemId)))
    .where(
      and(
        eq(docs.workspaceId, workspaceId),
        isNull(items.archivedAt),
        isNull(items.deletedAt),
        sql`(${inFolders} or ${docs.listId} in (${listsUnder(workspaceId, container)}))`,
      ),
    )
    .orderBy(asc(docs.itemId));
  return rows.map((row) => ItemIdRow.parse(row).id);
}
