import type { ExecutionContext } from '@physalis/contracts';
import { attachments, files, items } from '@physalis/db';
import { and, asc, eq, exists, inArray, isNull, ne, not, notExists, or, type SQLWrapper } from 'drizzle-orm';
import type { Transaction } from '../../../shared/persistence/index.ts';

function otherPersonChatLink(tx: Transaction, ctx: ExecutionContext, workspaceIdCol: SQLWrapper, fileIdCol: SQLWrapper) {
  return exists(
    tx
      .select({ id: attachments.id })
      .from(attachments)
      .innerJoin(items, and(eq(items.workspaceId, attachments.workspaceId), eq(items.id, attachments.ownerItemId)))
      .where(
        and(
          eq(attachments.workspaceId, workspaceIdCol),
          eq(attachments.fileItemId, fileIdCol),
          isNull(attachments.deletedAt),
          isNull(items.deletedAt),
          eq(attachments.ownerItemType, 'chat'),
          ne(items.authorActorId, ctx.actorId),
        ),
      ),
  );
}

function visibleOwnerLink(tx: Transaction, ctx: ExecutionContext, workspaceIdCol: SQLWrapper, fileIdCol: SQLWrapper) {
  return exists(
    tx
      .select({ id: attachments.id })
      .from(attachments)
      .innerJoin(items, and(eq(items.workspaceId, attachments.workspaceId), eq(items.id, attachments.ownerItemId)))
      .where(
        and(
          eq(attachments.workspaceId, workspaceIdCol),
          eq(attachments.fileItemId, fileIdCol),
          isNull(attachments.deletedAt),
          isNull(items.deletedAt),
          or(inArray(attachments.ownerItemType, ['task', 'doc']), and(eq(attachments.ownerItemType, 'chat'), eq(items.authorActorId, ctx.actorId))),
        ),
      ),
  );
}

export async function isOtherPersonChatFile(tx: Transaction, ctx: ExecutionContext, fileId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: files.itemId })
    .from(files)
    .where(and(eq(files.workspaceId, ctx.workspaceId), eq(files.itemId, fileId), otherPersonChatLink(tx, ctx, files.workspaceId, files.itemId), not(visibleOwnerLink(tx, ctx, files.workspaceId, files.itemId))));
  return rows.length > 0;
}

export async function downloadableFileIds(tx: Transaction, ctx: ExecutionContext, fileIds: readonly string[]): Promise<Set<string>> {
  if (fileIds.length === 0) return new Set();
  const rows = await tx
    .select({ id: files.itemId })
    .from(files)
    .where(
      and(
        eq(files.workspaceId, ctx.workspaceId),
        inArray(files.itemId, [...new Set(fileIds)]),
        eq(files.state, 'available'),
        or(not(otherPersonChatLink(tx, ctx, files.workspaceId, files.itemId)), visibleOwnerLink(tx, ctx, files.workspaceId, files.itemId)),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

export async function markFilesDeletedIfUnlinked(tx: Transaction, workspaceId: string, fileIds: readonly string[]): Promise<void> {
  if (fileIds.length === 0) return;
  const stillLinked = tx
    .select({ id: attachments.id })
    .from(attachments)
    .where(and(eq(attachments.workspaceId, files.workspaceId), eq(attachments.fileItemId, files.itemId), isNull(attachments.deletedAt)));
  await tx
    .update(files)
    .set({ state: 'deleted' })
    .where(and(eq(files.workspaceId, workspaceId), inArray(files.itemId, [...fileIds]), notExists(stillLinked)));
}

export async function lockFilesInOrder(tx: Transaction, workspaceId: string, fileIds: readonly string[]): Promise<void> {
  if (fileIds.length === 0) return;
  const ordered = [...new Set(fileIds)].sort();
  await tx
    .select({ id: files.itemId })
    .from(files)
    .where(and(eq(files.workspaceId, workspaceId), inArray(files.itemId, ordered)))
    .orderBy(asc(files.itemId))
    .for('update');
}
