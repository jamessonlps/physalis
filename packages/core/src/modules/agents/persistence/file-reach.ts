import { notFound, type ExecutionContext } from '@physalis/contracts';
import { attachments, docs, folders, items, lists, spaces, tasks } from '@physalis/db';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DomainFailure, type ReadScope } from '../../../shared/domain/index.ts';
import { docInScope, taskInScope, type Transaction } from '../../../shared/persistence/index.ts';
import type { LockedFileInfo } from '../../task-content/index.ts';

const LinkReachRow = z.object({
  ownerType: z.string(),
  ownerDeleted: z.boolean(),
  ownerArchived: z.boolean(),
  localOnly: z.boolean(),
  inScope: z.boolean(),
});

export async function assertFileReachableByAgent(
  tx: Transaction,
  ctx: ExecutionContext,
  effective: ReadScope,
  file: LockedFileInfo,
): Promise<void> {
  if (file.state !== 'available') throw new DomainFailure(notFound('file'));
  const rawLinks = await tx
    .select({
      ownerType: items.type,
      ownerDeleted: sql<boolean>`${items.deletedAt} is not null`,
      ownerArchived: sql<boolean>`${items.archivedAt} is not null`,
      localOnly: sql<boolean>`coalesce(${spaces.aiPolicy} = 'local_only', false)`,
      inScope: sql<boolean>`case
        when ${items.type} = 'task' then coalesce(${taskInScope(ctx.workspaceId, effective)}, true)
        when ${items.type} = 'doc' then coalesce(${docInScope(ctx.workspaceId, effective)}, true)
        else false
      end`,
    })
    .from(attachments)
    .innerJoin(items, and(eq(items.workspaceId, attachments.workspaceId), eq(items.id, attachments.ownerItemId)))
    .leftJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .leftJoin(lists, and(eq(lists.workspaceId, tasks.workspaceId), eq(lists.id, tasks.listId)))
    .leftJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .leftJoin(folders, and(eq(folders.workspaceId, docs.workspaceId), eq(folders.id, docs.folderId)))
    .leftJoin(spaces, and(eq(spaces.workspaceId, items.workspaceId), eq(spaces.id, sql`coalesce(${lists.spaceId}, ${docs.spaceId}, ${folders.spaceId}, (select dl.space_id from lists dl where dl.workspace_id = ${docs.workspaceId} and dl.id = ${docs.listId}))`)))
    .where(and(eq(attachments.workspaceId, ctx.workspaceId), eq(attachments.fileItemId, file.id), isNull(attachments.deletedAt)));
  const links = rawLinks.map((row) => LinkReachRow.parse(row));
  if (links.some((link) => link.localOnly)) throw new DomainFailure(notFound('file'));
  const visibleTaskOrDoc = links.some((link) => (link.ownerType === 'task' || link.ownerType === 'doc') && !link.ownerDeleted && !link.ownerArchived && link.inScope);
  if (visibleTaskOrDoc) return;
  if (links.length === 0) {
    const [fileItem] = await tx
      .select({ authorActorId: items.authorActorId })
      .from(items)
      .where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.id, file.id), isNull(items.deletedAt)));
    if (fileItem?.authorActorId === ctx.actorId) return;
  }
  throw new DomainFailure(notFound('file'));
}
