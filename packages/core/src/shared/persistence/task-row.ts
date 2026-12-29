import { TaskOutput, type WorkspaceId } from '@physalis/contracts';
import { items, tasks } from '@physalis/db';
import { and, eq, isNull, type SQL } from 'drizzle-orm';
import type { LockStrength } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import type { Transaction } from './transaction.ts';
import { UPDATED_BY_ACTOR_ID } from './updated-by.ts';

export const ITEM_ROW_COLUMNS = {
  id: items.id,
  workspaceId: items.workspaceId,
  ref: items.ref,
  title: items.title,
  revision: items.revision,
  authorActorId: items.authorActorId,
  createdAt: items.createdAt,
  updatedAt: items.updatedAt,
  archivedAt: items.archivedAt,
};

export const ITEM_COLUMNS = { ...ITEM_ROW_COLUMNS, updatedByActorId: UPDATED_BY_ACTOR_ID };

export const TASK_COLUMNS = {
  descriptionMd: tasks.descriptionMd,
  listId: tasks.listId,
  parentTaskId: tasks.parentTaskId,
  statusId: tasks.statusId,
  taskType: tasks.taskType,
  priority: tasks.priority,
  startDate: tasks.startDate,
  dueDate: tasks.dueDate,
  assigneeActorId: tasks.assigneeActorId,
  estimateMinutes: tasks.estimateMinutes,
  position: tasks.position,
};

const TaskRow = TaskOutput.extend({
  createdAt: z.date(),
  updatedAt: z.date(),
  archivedAt: z.date().nullable(),
});

export function toTaskOutput(row: unknown): TaskOutput {
  const parsed = TaskRow.parse(row);
  return {
    ...parsed,
    createdAt: parsed.createdAt.toISOString(),
    updatedAt: parsed.updatedAt.toISOString(),
    archivedAt: parsed.archivedAt === null ? null : parsed.archivedAt.toISOString(),
  };
}

export async function findTask(
  tx: Transaction,
  workspaceId: WorkspaceId,
  condition: SQL,
  lock?: LockStrength,
): Promise<TaskOutput | undefined> {
  const query = tx
    .select({ ...ITEM_COLUMNS, ...TASK_COLUMNS })
    .from(items)
    .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .where(and(eq(items.workspaceId, workspaceId), isNull(items.deletedAt), condition));
  const [row] = lock === undefined ? await query : await query.for(lock);
  return row === undefined ? undefined : toTaskOutput(row);
}
