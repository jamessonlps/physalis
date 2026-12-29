import type { ListId, TaskId, WorkspaceId } from '@physalis/contracts';
import { tasks } from '@physalis/db';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { keyBetween, planRebalance, positionAfter } from '../../../shared/domain/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

export interface SiblingLevel {
  readonly workspaceId: WorkspaceId;
  readonly listId: ListId;
  readonly parentTaskId: TaskId | null;
}

export function siblingsOf(level: SiblingLevel) {
  return and(
    eq(tasks.workspaceId, level.workspaceId),
    eq(tasks.listId, level.listId),
    level.parentTaskId === null ? isNull(tasks.parentTaskId) : eq(tasks.parentTaskId, level.parentTaskId),
  );
}

const LastPosition = z.object({ last: z.string().nullable() });

export async function lastSiblingPosition(tx: Transaction, level: SiblingLevel): Promise<string | null> {
  const rows = await tx
    .select({ last: sql<string | null>`max(${tasks.position})` })
    .from(tasks)
    .where(siblingsOf(level));
  return LastPosition.parse(rows[0]).last;
}

export async function rebalanceSiblings(tx: Transaction, level: SiblingLevel): Promise<void> {
  const siblings = await tx
    .select({ id: tasks.itemId, statusId: tasks.statusId, position: tasks.position })
    .from(tasks)
    .where(siblingsOf(level))
    .orderBy(asc(tasks.itemId))
    .for('no key update');
  const updates = planRebalance(siblings);
  const values = sql.join(
    updates.map((update) => sql`(${update.id}::uuid, ${update.position}::text)`),
    sql`, `,
  );
  await tx.execute(sql`
    update ${tasks} set position = moved.position
    from (values ${values}) as moved(item_id, position)
    where ${tasks.workspaceId} = ${level.workspaceId} and ${tasks.itemId} = moved.item_id`);
}

export async function positionAtEnd(tx: Transaction, level: SiblingLevel): Promise<string> {
  const atEnd = keyBetween(await lastSiblingPosition(tx, level), null);
  if (atEnd !== null) return atEnd;
  await rebalanceSiblings(tx, level);
  return positionAfter(await lastSiblingPosition(tx, level));
}
