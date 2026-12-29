import { ListId, StatusId, TaskId, type WorkspaceId } from '@physalis/contracts';
import { items, tasks } from '@physalis/db';
import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { comparePositions } from '../../../shared/domain/index.ts';
import { lockListPositions } from '../../../shared/persistence/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';
import { enqueueIndexing, type IndexingQueue } from '../../../shared/persistence/index.ts';

export const PlacedRow = z.object({
  id: TaskId,
  ref: z.string(),
  listId: ListId,
  parentTaskId: TaskId.nullable(),
  statusId: StatusId,
  position: z.string(),
  revision: z.int().min(1),
  archived: z.boolean(),
  deleted: z.boolean(),
});
export type PlacedRow = z.infer<typeof PlacedRow>;

const PLACED_COLUMNS = {
  id: items.id,
  ref: items.ref,
  listId: tasks.listId,
  parentTaskId: tasks.parentTaskId,
  statusId: tasks.statusId,
  position: tasks.position,
  revision: items.revision,
  archived: sql<boolean>`${items.archivedAt} is not null`,
  deleted: sql<boolean>`${items.deletedAt} is not null`,
};

export async function placedTasks(tx: Transaction, workspaceId: WorkspaceId, condition: SQL | undefined, lock: boolean): Promise<PlacedRow[]> {
  const query = tx
    .select(PLACED_COLUMNS)
    .from(tasks)
    .innerJoin(items, and(eq(items.workspaceId, tasks.workspaceId), eq(items.id, tasks.itemId)))
    .where(and(eq(tasks.workspaceId, workspaceId), condition))
    .orderBy(asc(items.id));
  const rows = lock ? await query.for('no key update') : await query;
  return rows.map((row) => PlacedRow.parse(row));
}

export function taskIdIn(ids: readonly string[]): SQL {
  return inArray(tasks.itemId, [...ids]);
}

export function taskOrChildOf(ids: readonly string[], parentIds: readonly string[]): SQL {
  return sql`(${inArray(tasks.itemId, [...ids])} or ${inArray(tasks.parentTaskId, [...parentIds])})`;
}

export async function lockListsInOrder(tx: Transaction, workspaceId: WorkspaceId, listIds: readonly ListId[]): Promise<void> {
  const unique = [...new Set(listIds)].sort(comparePositions);
  for (const listId of unique) await lockListPositions(tx, workspaceId, ListId.parse(listId));
}

export interface PlaceUpdate {
  readonly id: TaskId;
  readonly listId: ListId;
  readonly statusId: StatusId;
  readonly parentTaskId: TaskId | null;
  readonly position: string;
}

const Bumped = z.object({ id: TaskId, revision: z.int().min(2) });

export async function applyPlaces(
  tx: Transaction,
  workspaceId: WorkspaceId,
  updates: readonly PlaceUpdate[],
  indexing: IndexingQueue | null,
): Promise<Map<TaskId, number>> {
  const values = sql.join(
    updates.map((update) => sql`(${update.id}::uuid, ${update.listId}::uuid, ${update.statusId}::uuid, ${update.parentTaskId}::uuid, ${update.position}::text)`),
    sql`, `,
  );
  await tx.execute(sql`
    update ${tasks} set list_id = placed.list_id, status_id = placed.status_id, parent_task_id = placed.parent_task_id, position = placed.position
    from (values ${values}) as placed(item_id, list_id, status_id, parent_task_id, position)
    where ${tasks.workspaceId} = ${workspaceId} and ${tasks.itemId} = placed.item_id`);
  const bumped = await tx
    .update(items)
    .set({ revision: sql`${items.revision} + 1`, updatedAt: sql`now()` })
    .where(and(eq(items.workspaceId, workspaceId), inArray(items.id, updates.map((update) => update.id))))
    .returning({ id: items.id, revision: items.revision });
  await enqueueIndexing(tx, indexing, workspaceId, updates.map((update) => update.id));
  return new Map(bumped.map((row) => Bumped.parse(row)).map((row) => [row.id, row.revision]));
}

export function placeOf(row: { readonly listId: string; readonly statusId: string; readonly parentTaskId: string | null; readonly position: string }) {
  return { listId: row.listId, statusId: row.statusId, parentTaskId: row.parentTaskId, position: row.position };
}
