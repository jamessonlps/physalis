import { IanaTimeZone, type UserId, type WorkspaceId } from '@physalis/contracts';
import { actors, items, reminders, statuses, tasks, users } from '@physalis/db';
import { and, asc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { effectiveFireAt } from '../domain/reminder.ts';
import { TaskStateRow, triggerOf } from './reminder-row.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

const ScheduledRow = TaskStateRow.extend({
  id: z.uuid(),
  workspaceId: z.uuid(),
  triggerKind: z.enum(['before_due', 'at']),
  daysBefore: z.int().nullable(),
  timeOfDay: z.string().nullable(),
  at: z.date().nullable(),
  fireAt: z.date().nullable(),
  timeZone: IanaTimeZone,
});

const SCHEDULED = and(eq(reminders.state, 'scheduled'), isNull(reminders.deletedAt));

async function recompute(tx: Transaction, condition: SQL | undefined): Promise<void> {
  const rows = await tx
    .select({
      id: reminders.id,
      workspaceId: reminders.workspaceId,
      triggerKind: reminders.triggerKind,
      daysBefore: reminders.daysBefore,
      timeOfDay: reminders.timeOfDay,
      at: reminders.at,
      fireAt: reminders.fireAt,
      dueDate: tasks.dueDate,
      statusGroup: statuses.group,
      archived: sql<boolean>`${items.archivedAt} is not null`,
      deleted: sql<boolean>`${items.deletedAt} is not null`,
      timeZone: users.timezone,
    })
    .from(reminders)
    .innerJoin(items, and(eq(items.workspaceId, reminders.workspaceId), eq(items.id, reminders.itemId)))
    .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .innerJoin(statuses, and(eq(statuses.workspaceId, tasks.workspaceId), eq(statuses.id, tasks.statusId)))
    .innerJoin(actors, and(eq(actors.workspaceId, reminders.workspaceId), eq(actors.id, reminders.authorActorId)))
    .innerJoin(users, eq(users.id, actors.userId))
    .where(and(SCHEDULED, condition))
    .orderBy(asc(reminders.id));
  for (const raw of rows) {
    const row = ScheduledRow.parse(raw);
    const next = effectiveFireAt(triggerOf(row), row, row.timeZone);
    if ((next === null ? null : next.getTime()) === (row.fireAt === null ? null : row.fireAt.getTime())) continue;
    await tx
      .update(reminders)
      .set({ fireAt: next, updatedAt: sql`now()` })
      .where(and(eq(reminders.workspaceId, row.workspaceId), eq(reminders.id, row.id), SCHEDULED));
  }
}

export async function refreshReminderTimes(tx: Transaction, workspaceId: WorkspaceId, taskIds: readonly string[]): Promise<void> {
  if (taskIds.length === 0) return;
  await recompute(tx, and(eq(reminders.workspaceId, workspaceId), inArray(reminders.itemId, [...taskIds])));
}

export async function refreshAuthorReminderTimes(tx: Transaction, userId: UserId): Promise<void> {
  const authored = tx.select({ id: actors.id }).from(actors).where(eq(actors.userId, userId));
  await recompute(tx, and(eq(reminders.triggerKind, 'before_due'), inArray(reminders.authorActorId, authored)));
}
