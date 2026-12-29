import type { ExecutionContext, UndoContainerKind, WorkspaceId } from '@physalis/contracts';
import { activity, docs, folders, items, lists, spaces, tasks } from '@physalis/db';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { containerHasVisibleChild, type ContainerChildren } from '../domain/archive-container.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

export interface ArchiveContainerOptions {
  readonly operation: string;
  readonly compensatedActivityId: string;
  readonly traceId: string | null;
}

export async function archiveContainerRow(
  tx: Transaction,
  ctx: ExecutionContext,
  container: { readonly kind: UndoContainerKind; readonly id: string },
  options: ArchiveContainerOptions,
): Promise<void> {
  const table = { space: spaces, folder: folders, list: lists }[container.kind];
  await tx
    .update(table)
    .set({ archivedAt: sql`clock_timestamp()` })
    .where(and(eq(table.workspaceId, ctx.workspaceId), eq(table.id, container.id)));
  await tx.insert(activity).values({
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorId,
    operation: options.operation,
    itemId: null,
    before: { kind: container.kind, id: container.id },
    after: null,
    revision: null,
    compensatedActivityId: options.compensatedActivityId,
    traceId: options.traceId,
    sessionId: null,
  });
}

export type ArchiveCreatedOutcome = 'archived' | 'already_archived' | 'not_empty';

const LockedRow = z.object({ archived: z.boolean() });

async function childrenOf(tx: Transaction, workspaceId: WorkspaceId, container: { readonly kind: 'folder' | 'list'; readonly id: string }): Promise<ContainerChildren> {
  const listId = container.kind === 'list' ? container.id : null;
  const folderId = container.kind === 'folder' ? container.id : null;
  const taskRows =
    listId === null
      ? []
      : await tx
          .select({ id: tasks.itemId, listId: tasks.listId })
          .from(tasks)
          .innerJoin(items, and(eq(items.workspaceId, tasks.workspaceId), eq(items.id, tasks.itemId)))
          .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.listId, listId), isNull(items.archivedAt), isNull(items.deletedAt)));
  const docRows = await tx
    .select({ id: docs.itemId, spaceId: docs.spaceId, folderId: docs.folderId, listId: docs.listId })
    .from(docs)
    .innerJoin(items, and(eq(items.workspaceId, docs.workspaceId), eq(items.id, docs.itemId)))
    .where(
      and(
        eq(docs.workspaceId, workspaceId),
        isNull(items.archivedAt),
        isNull(items.deletedAt),
        listId === null ? eq(docs.folderId, container.id) : eq(docs.listId, listId),
      ),
    );
  if (folderId === null) return { tasks: taskRows, docs: docRows, lists: [], folders: [] };
  const listRows = await tx
    .select({ id: lists.id, spaceId: lists.spaceId, folderId: lists.folderId })
    .from(lists)
    .where(and(eq(lists.workspaceId, workspaceId), eq(lists.folderId, folderId), isNull(lists.archivedAt)));
  const folderRows = await tx
    .select({ id: folders.id, spaceId: folders.spaceId, parentFolderId: folders.parentFolderId })
    .from(folders)
    .where(and(eq(folders.workspaceId, workspaceId), eq(folders.parentFolderId, folderId), isNull(folders.archivedAt)));
  return { tasks: taskRows, docs: docRows, lists: listRows, folders: folderRows };
}

export async function archiveCreatedContainerInTransaction(
  tx: Transaction,
  ctx: ExecutionContext,
  container: { readonly kind: 'folder' | 'list'; readonly id: string },
  options: ArchiveContainerOptions,
): Promise<ArchiveCreatedOutcome> {
  const table = container.kind === 'folder' ? folders : lists;
  const [row] = await tx
    .select({ archived: sql<boolean>`${table.archivedAt} is not null` })
    .from(table)
    .where(and(eq(table.workspaceId, ctx.workspaceId), eq(table.id, container.id)))
    .for('update');
  if (LockedRow.parse(row).archived) return 'already_archived';
  if (containerHasVisibleChild(container.kind, container.id, await childrenOf(tx, ctx.workspaceId, container))) return 'not_empty';
  await archiveContainerRow(tx, ctx, container, options);
  return 'archived';
}
