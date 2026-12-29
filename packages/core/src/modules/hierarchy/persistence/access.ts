import {
  FOLDER_OUTSIDE_SPACE,
  notFound,
  validation,
  type AgentRoot,
  type FolderId,
  ListId,
  type SpaceId,
  type StatusId,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, folders, lists, spaces, statuses } from '@physalis/db';
import { and, asc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { TargetChain } from '../../../shared/domain/index.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { chainFrom, folderPathArchived, type Transaction } from '../../../shared/persistence/index.ts';

export async function locateRoot(tx: Transaction, workspaceId: WorkspaceId, root: AgentRoot, includeArchived: boolean): Promise<TargetChain> {
  switch (root.kind) {
    case 'workspace':
      return { spaceId: null, folderIds: [], listId: null };
    case 'space': {
      const [row] = await tx
        .select({ id: spaces.id })
        .from(spaces)
        .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, root.id), includeArchived ? undefined : isNull(spaces.archivedAt)));
      if (row === undefined) throw new DomainFailure(notFound('space'));
      return { spaceId: row.id, folderIds: [], listId: null };
    }
    case 'folder': {
      const [row] = await tx
        .select({ spaceId: folders.spaceId, pathIds: folders.pathIds })
        .from(folders)
        .where(and(eq(folders.workspaceId, workspaceId), eq(folders.id, root.id), includeArchived ? undefined : folderActive()));
      if (row === undefined) throw new DomainFailure(notFound('folder'));
      return { spaceId: row.spaceId, folderIds: row.pathIds, listId: null };
    }
    case 'list': {
      const [row] = await tx
        .select({ spaceId: lists.spaceId, folderPath: folders.pathIds })
        .from(lists)
        .leftJoin(folders, and(eq(folders.workspaceId, lists.workspaceId), eq(folders.id, lists.folderId)))
        .where(and(eq(lists.workspaceId, workspaceId), eq(lists.id, root.id), includeArchived ? undefined : isNull(lists.archivedAt)));
      if (row === undefined) throw new DomainFailure(notFound('list'));
      return chainFrom(row.spaceId, row.folderPath, root.id);
    }
  }
}

export async function assertSpaceExists(tx: Transaction, workspaceId: WorkspaceId, spaceId: SpaceId): Promise<void> {
  const rows = await tx
    .select({ id: spaces.id })
    .from(spaces)
    .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId), isNull(spaces.archivedAt)));
  if (rows.length === 0) throw new DomainFailure(notFound('space'));
}

function folderActive(): SQL {
  return sql`not ${folderPathArchived(folders.pathIds)}`;
}

export async function assertFolderExists(tx: Transaction, workspaceId: WorkspaceId, folderId: FolderId): Promise<void> {
  const rows = await tx
    .select({ id: folders.id })
    .from(folders)
    .where(and(eq(folders.workspaceId, workspaceId), eq(folders.id, folderId), folderActive()));
  if (rows.length === 0) throw new DomainFailure(notFound('folder'));
}

export async function assertFolderInSpace(
  tx: Transaction,
  workspaceId: WorkspaceId,
  spaceId: SpaceId,
  folderId: FolderId,
  field: 'folderId' | 'parentFolderId' = 'folderId',
): Promise<string[]> {
  const [folder] = await tx
    .select({ spaceId: folders.spaceId, pathIds: folders.pathIds })
    .from(folders)
    .where(and(eq(folders.workspaceId, workspaceId), eq(folders.id, folderId), folderActive()));
  if (folder === undefined) throw new DomainFailure(notFound('folder'));
  if (folder.spaceId !== spaceId) {
    throw new DomainFailure(validation([{ path: [field], code: FOLDER_OUTSIDE_SPACE }]));
  }
  return folder.pathIds;
}

export async function locateList(tx: Transaction, workspaceId: WorkspaceId, listId: string): Promise<TargetChain> {
  const [list] = await tx
    .select({ spaceId: lists.spaceId, folderIds: sql<string[]>`coalesce(${folders.pathIds}, '{}'::uuid[])`, listId: lists.id })
    .from(lists)
    .leftJoin(folders, and(eq(folders.workspaceId, lists.workspaceId), eq(folders.id, lists.folderId)))
    .where(and(eq(lists.workspaceId, workspaceId), eq(lists.id, listId), isNull(lists.archivedAt)));
  if (list === undefined) throw new DomainFailure(notFound('list'));
  return { spaceId: list.spaceId, folderIds: z.array(z.uuid()).parse(list.folderIds), listId: list.listId };
}

export async function assertListExists(tx: Transaction, workspaceId: WorkspaceId, listId: ListId): Promise<void> {
  const rows = await tx
    .select({ id: lists.id })
    .from(lists)
    .where(and(eq(lists.workspaceId, workspaceId), eq(lists.id, listId), isNull(lists.archivedAt)));
  if (rows.length === 0) throw new DomainFailure(notFound('list'));
}

export async function assertListRecorded(tx: Transaction, workspaceId: WorkspaceId, listId: ListId): Promise<void> {
  const rows = await tx
    .select({ id: lists.id })
    .from(lists)
    .where(and(eq(lists.workspaceId, workspaceId), eq(lists.id, listId)));
  if (rows.length === 0) throw new DomainFailure(notFound('list'));
}

export async function assertListsExist(tx: Transaction, workspaceId: WorkspaceId, listIds: readonly ListId[]): Promise<void> {
  const rows = await tx
    .select({ id: lists.id })
    .from(lists)
    .where(and(eq(lists.workspaceId, workspaceId), inArray(lists.id, [...listIds]), isNull(lists.archivedAt)));
  if (rows.length !== new Set(listIds).size) throw new DomainFailure(notFound('list'));
}

export async function assertStatusInList(
  tx: Transaction,
  workspaceId: WorkspaceId,
  listId: ListId,
  statusId: StatusId,
  path: readonly string[],
): Promise<void> {
  const [status] = await tx
    .select({ listId: statuses.listId })
    .from(statuses)
    .where(and(eq(statuses.workspaceId, workspaceId), eq(statuses.id, statusId)))
    .for('key share');
  if (status === undefined) throw new DomainFailure(notFound('status'));
  if (status.listId !== listId) {
    throw new DomainFailure(validation([{ path: [...path], code: 'status_outside_list' }]));
  }
}

export async function formerStatuses(tx: Transaction, workspaceId: WorkspaceId, where: SQL | undefined, lock: boolean): Promise<ReadonlySet<string>> {
  const former = tx
    .select({ id: sql`(${activity.before}->>'statusId')::uuid` })
    .from(activity)
    .where(and(eq(activity.workspaceId, workspaceId), sql`${activity.before} ? 'statusId'`, where));
  const query = tx
    .select({ id: statuses.id })
    .from(statuses)
    .where(and(eq(statuses.workspaceId, workspaceId), inArray(statuses.id, former)))
    .orderBy(asc(statuses.id));
  const rows = lock ? await query.for('key share') : await query;
  return new Set(rows.map((row) => row.id));
}

export async function resolveStatus(
  tx: Transaction,
  workspaceId: WorkspaceId,
  listId: ListId,
  statusId: StatusId | null,
): Promise<string> {
  if (statusId !== null) {
    await assertStatusInList(tx, workspaceId, listId, statusId, ['statusId']);
    return statusId;
  }
  const [fallback] = await tx
    .select({ id: statuses.id })
    .from(statuses)
    .where(
      and(
        eq(statuses.workspaceId, workspaceId),
        eq(statuses.listId, listId),
        eq(statuses.group, 'not_started'),
        eq(statuses.isDefault, true),
      ),
    );
  if (fallback === undefined) {
    throw new DomainFailure(validation([{ path: ['statusId'], code: 'list_without_default_status' }]));
  }
  return fallback.id;
}
