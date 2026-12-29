import { TaskSummary, type WorkspaceId } from '@physalis/contracts';
import { items, statuses, tasks } from '@physalis/db';
import { and, count, eq, isNull } from 'drizzle-orm';
import type { SelectedFields } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import type { Transaction } from './transaction.ts';
import { UPDATED_BY_ACTOR_ID } from './updated-by.ts';

export const SUMMARY_COLUMNS = {
  id: items.id,
  ref: items.ref,
  title: items.title,
  listId: tasks.listId,
  parentTaskId: tasks.parentTaskId,
  statusId: tasks.statusId,
  statusGroup: statuses.group,
  priority: tasks.priority,
  taskType: tasks.taskType,
  startDate: tasks.startDate,
  dueDate: tasks.dueDate,
  assigneeActorId: tasks.assigneeActorId,
  estimateMinutes: tasks.estimateMinutes,
  position: tasks.position,
  revision: items.revision,
  updatedByActorId: UPDATED_BY_ACTOR_ID,
  updatedAt: items.updatedAt,
};

export const SummaryRow = TaskSummary.omit({ subtasks: true, tags: true, checklist: true, fields: true, blockedBy: true, blocking: true, updatedAt: true }).extend({ updatedAt: z.date() });
export type SummaryRow = z.infer<typeof SummaryRow>;

export function summaryFrom(tx: Transaction) {
  return summaryWith(tx, {});
}

export function summaryWith<Extra extends SelectedFields>(tx: Transaction, extra: Extra) {
  return tx
    .select({ ...SUMMARY_COLUMNS, ...extra })
    .from(items)
    .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .innerJoin(statuses, and(eq(statuses.workspaceId, tasks.workspaceId), eq(statuses.id, tasks.statusId)));
}

export function countFrom(tx: Transaction) {
  return tx
    .select({ total: count() })
    .from(items)
    .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .innerJoin(statuses, and(eq(statuses.workspaceId, tasks.workspaceId), eq(statuses.id, tasks.statusId)));
}

export function visibleTask(workspaceId: WorkspaceId) {
  return and(eq(items.workspaceId, workspaceId), isNull(items.deletedAt), isNull(items.archivedAt));
}
