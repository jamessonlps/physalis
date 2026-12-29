import { WorkspaceId } from '@physalis/contracts';
import {
  activity,
  attachments,
  checklists,
  chunks,
  comments,
  favorites,
  fieldValues,
  importNotes,
  importUnresolvedLinks,
  itemTags,
  items,
  links,
  taskPullRequests,
  notifications,
  projectionState,
  reminders,
  tasks,
  type Database,
} from '@physalis/db';
import { NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, inArray, isNotNull, or, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { purgeableOfBatch, PURGE_TASK_OPERATION, trashPurgeCutoff } from '../domain/trash.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import { lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import { scrubPurgedActivity, scrubStructuredText } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

export const TRASH_PURGE_BATCH_SIZE = 200;

export interface TrashPurgeResult {
  readonly purged: number;
}

const Purged = z.object({ id: z.uuid(), ref: z.string(), actorId: z.uuid() });
export type PurgedRow = z.infer<typeof Purged>;

export async function purgeTasks(tx: Transaction, workspaceId: WorkspaceId, ids: readonly string[], actorFor: string | null): Promise<PurgedRow[]> {
  const found = await tx
    .select({ id: items.id, ref: items.ref, actorId: sql<string>`coalesce(${actorFor}::uuid, ${items.deletedByActorId}, ${items.authorActorId})` })
    .from(items)
    .where(and(eq(items.workspaceId, workspaceId), inArray(items.id, [...ids])))
    .orderBy(asc(items.id));
  const purged = found.map((row) => Purged.parse(row));
  const mine = (column: AnyPgColumn, itemColumn: AnyPgColumn) => and(eq(column, workspaceId), inArray(itemColumn, [...ids]));

  await scrubPurgedActivity(tx, workspaceId, ids);
  await tx.insert(activity).values(
    purged.map((row) => ({ workspaceId, actorId: row.actorId, operation: PURGE_TASK_OPERATION, itemId: null, before: { ref: row.ref }, after: null, revision: null, traceId: null, sessionId: null })),
  );

  await scrubStructuredText(tx, workspaceId, 'task', purged.map((row) => ({ id: row.id, ref: row.ref })));

  await tx.delete(chunks).where(mine(chunks.workspaceId, chunks.itemId));
  await tx.delete(projectionState).where(mine(projectionState.workspaceId, projectionState.itemId));
  await tx.delete(itemTags).where(mine(itemTags.workspaceId, itemTags.itemId));
  await tx.delete(fieldValues).where(mine(fieldValues.workspaceId, fieldValues.itemId));
  await tx.delete(checklists).where(mine(checklists.workspaceId, checklists.itemId));
  await tx.delete(comments).where(mine(comments.workspaceId, comments.itemId));
  await tx.delete(favorites).where(mine(favorites.workspaceId, favorites.itemId));
  await tx.delete(notifications).where(mine(notifications.workspaceId, notifications.itemId));
  await tx.delete(reminders).where(mine(reminders.workspaceId, reminders.itemId));
  await tx.delete(links).where(and(eq(links.workspaceId, workspaceId), or(inArray(links.fromItemId, [...ids]), inArray(links.toItemId, [...ids]))));
  await tx.delete(attachments).where(and(eq(attachments.workspaceId, workspaceId), inArray(attachments.ownerItemId, [...ids])));
  await tx.delete(taskPullRequests).where(mine(taskPullRequests.workspaceId, taskPullRequests.itemId));
  const notes = tx.select({ id: importNotes.id }).from(importNotes).where(and(eq(importNotes.workspaceId, workspaceId), inArray(importNotes.targetItemId, [...ids])));
  await tx.delete(importUnresolvedLinks).where(and(eq(importUnresolvedLinks.workspaceId, workspaceId), inArray(importUnresolvedLinks.fromNoteId, notes)));
  await tx.delete(importNotes).where(and(eq(importNotes.workspaceId, workspaceId), inArray(importNotes.targetItemId, [...ids])));
  await tx
    .update(importUnresolvedLinks)
    .set({ suggestionItemId: null })
    .where(and(eq(importUnresolvedLinks.workspaceId, workspaceId), inArray(importUnresolvedLinks.suggestionItemId, [...ids])));
  await tx
    .update(importUnresolvedLinks)
    .set({ resolvedItemId: null, resolvedAt: null })
    .where(and(eq(importUnresolvedLinks.workspaceId, workspaceId), inArray(importUnresolvedLinks.resolvedItemId, [...ids])));
  await tx
    .update(tasks)
    .set({ recurrenceSpawnedTaskId: null })
    .where(and(eq(tasks.workspaceId, workspaceId), inArray(tasks.recurrenceSpawnedTaskId, [...ids])));
  await tx.delete(tasks).where(and(eq(tasks.workspaceId, workspaceId), inArray(tasks.itemId, [...ids])));
  await tx.delete(items).where(and(eq(items.workspaceId, workspaceId), inArray(items.id, [...ids])));
  return purged;
}

function dueFor(cutoff: Date): SQL {
  return sql`(${items.deletedAt} is not null and ${items.deletedAt} <= ${cutoff.toISOString()}::timestamptz and not exists (
    select 1 from ${tasks} as child_task
    inner join ${items} as child_item on child_item.workspace_id = child_task.workspace_id and child_item.id = child_task.item_id
    where child_task.workspace_id = ${tasks.workspaceId} and child_task.parent_task_id = ${tasks.itemId}
      and (child_item.deleted_at is null or child_item.deleted_at > ${cutoff.toISOString()}::timestamptz)))`;
}

const IdRow = z.object({ id: z.uuid() });
const ChildRow = z.object({ id: z.uuid(), parentTaskId: z.uuid() });

async function purgeBatch(db: Database, workspaceId: WorkspaceId, cutoff: Date, size: number): Promise<number> {
  return inTransaction(db, async (tx) => {
    await lockWorkspaceStructure(tx, workspaceId);
    const hasChildren = sql`exists (select 1 from ${tasks} as sub where sub.workspace_id = ${tasks.workspaceId} and sub.parent_task_id = ${tasks.itemId})`;
    const locked = await tx
      .select({ id: items.id })
      .from(items)
      .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
      .where(and(eq(items.workspaceId, workspaceId), dueFor(cutoff)))
      .orderBy(asc(hasChildren), asc(items.deletedAt), asc(items.id))
      .limit(size)
      .for('update', { skipLocked: true, of: items });
    if (locked.length === 0) return 0;
    const lockedIds = locked.map((row) => IdRow.parse(row).id);
    const children = await tx
      .select({ id: tasks.itemId, parentTaskId: tasks.parentTaskId })
      .from(tasks)
      .where(and(eq(tasks.workspaceId, workspaceId), inArray(tasks.parentTaskId, lockedIds)));
    const childrenOf = new Map<string, string[]>();
    for (const child of children.map((row) => ChildRow.parse(row))) childrenOf.set(child.parentTaskId, [...(childrenOf.get(child.parentTaskId) ?? []), child.id]);
    const ids = purgeableOfBatch(lockedIds, childrenOf);
    if (ids.length === 0) return 0;
    return (await purgeTasks(tx, workspaceId, ids, null)).length;
  });
}

export async function purgeExpiredTrash(db: Database, workspaceId: string, now: Date, options: { readonly batchSize?: number } = {}): Promise<TrashPurgeResult> {
  const workspace = WorkspaceId.parse(workspaceId);
  const size = options.batchSize ?? TRASH_PURGE_BATCH_SIZE;
  const cutoff = trashPurgeCutoff(now);
  return withSpan(SPAN_NAMES.trashPurge, { workspace_id: workspace, session_id: NO_SESSION, feature: FEATURES.tasks }, async () => {
    let purged = 0;
    for (;;) {
      const batch = await purgeBatch(db, workspace, cutoff, size);
      if (batch === 0) return { purged };
      purged += batch;
    }
  });
}

const WorkspaceRow = z.object({ workspaceId: WorkspaceId });

export async function workspacesWithExpiredTrash(db: Database, now: Date): Promise<WorkspaceId[]> {
  const cutoff = trashPurgeCutoff(now);
  const rows = await inTransaction(db, (tx) =>
    tx
      .selectDistinct({ workspaceId: items.workspaceId })
      .from(items)
      .where(and(inArray(items.type, ['task', 'doc']), isNotNull(items.deletedAt), sql`${items.deletedAt} <= ${cutoff.toISOString()}::timestamptz`))
      .orderBy(asc(items.workspaceId)),
  );
  return rows.map((row) => WorkspaceRow.parse(row).workspaceId);
}
