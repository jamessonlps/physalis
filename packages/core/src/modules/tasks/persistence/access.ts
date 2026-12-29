import { notFound, validation, ListId, TaskId, type WorkspaceId } from '@physalis/contracts';
import { items, tasks } from '@physalis/db';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { taskLocatorCondition } from '../../../shared/persistence/index.ts';
import { parentRefusal } from '../domain/set-task-parent.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

const ParentRowSchema = z.object({ id: TaskId, listId: ListId, parentTaskId: TaskId.nullable(), archived: z.boolean() });

export async function assertParentAccepts(
  tx: Transaction,
  workspaceId: WorkspaceId,
  listId: ListId,
  parentLocator: string,
): Promise<TaskId> {
  const [parent] = await tx
    .select({ id: items.id, listId: tasks.listId, parentTaskId: tasks.parentTaskId, archived: sql<boolean>`${items.archivedAt} is not null` })
    .from(tasks)
    .innerJoin(items, and(eq(items.workspaceId, tasks.workspaceId), eq(items.id, tasks.itemId)))
    .where(and(eq(tasks.workspaceId, workspaceId), taskLocatorCondition(parentLocator), isNull(items.deletedAt)))
    .for('share');
  if (parent === undefined) throw new DomainFailure(notFound('task'));
  const found = ParentRowSchema.parse(parent);
  const refusal = parentRefusal(found, listId);
  if (refusal !== null) throw new DomainFailure(validation([refusal]));
  return found.id;
}
