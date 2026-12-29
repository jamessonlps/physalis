import { WorkspaceId } from '@physalis/contracts';
import { items, notifications, reminders, statuses, tasks, type Database } from '@physalis/db';
import { ATTRIBUTES, NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, isNotNull, isNull, lt, lte, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DISPATCH_FAILED, deliveryOf, NOTIFICATION_RETENTION_DAYS, remindersApply } from '../domain/reminder.ts';
import { TaskStateRow } from './reminder-row.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

export const DISPATCH_BATCH_SIZE = 100;
export const CLEANUP_BATCH_SIZE = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface DispatchOptions {
  readonly lastAttempt: boolean;
}

export interface DispatchResult {
  readonly sent: number;
  readonly recovered: number;
  readonly skipped: number;
  readonly failed: number;
}

const DueRow = z.object({ id: z.uuid(), itemId: z.uuid(), authorActorId: z.uuid(), fireAt: z.date() });

function dueAt(now: Date) {
  return and(eq(reminders.state, 'scheduled'), isNull(reminders.deletedAt), isNotNull(reminders.fireAt), lte(reminders.fireAt, now));
}

async function taskStateOf(tx: Transaction, workspaceId: WorkspaceId, itemId: string) {
  const [row] = await tx
    .select({
      dueDate: tasks.dueDate,
      statusGroup: statuses.group,
      archived: sql<boolean>`${items.archivedAt} is not null`,
      deleted: sql<boolean>`${items.deletedAt} is not null`,
    })
    .from(items)
    .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .innerJoin(statuses, and(eq(statuses.workspaceId, tasks.workspaceId), eq(statuses.id, tasks.statusId)))
    .where(and(eq(items.workspaceId, workspaceId), eq(items.id, itemId)));
  return TaskStateRow.parse(row);
}

export async function dispatchDueReminders(db: Database, workspaceId: string, now: Date, options: DispatchOptions): Promise<DispatchResult> {
  const workspace = WorkspaceId.parse(workspaceId);
  return withSpan(
    SPAN_NAMES.reminderDispatch,
    { workspace_id: workspace, session_id: NO_SESSION, feature: FEATURES.reminders },
    async (span) => {
      const counts = { sent: 0, recovered: 0, skipped: 0, failed: 0 };
      const failedIds: string[] = [];
      for (;;) {
        const taken = await inTransaction(db, async (tx) => {
          const due = (
            await tx
              .select({ id: reminders.id, itemId: reminders.itemId, authorActorId: reminders.authorActorId, fireAt: reminders.fireAt })
              .from(reminders)
              .where(and(eq(reminders.workspaceId, workspace), dueAt(now), notInArray(reminders.id, failedIds)))
              .orderBy(asc(reminders.fireAt), asc(reminders.id))
              .limit(DISPATCH_BATCH_SIZE)
              .for('update', { skipLocked: true })
          ).map((row) => DueRow.parse(row));
          for (const reminder of due) {
            const mine = and(eq(reminders.workspaceId, workspace), eq(reminders.id, reminder.id));
            try {
              const outcome = await tx.transaction(async (savepoint) => {
                if (!remindersApply(await taskStateOf(savepoint, workspace, reminder.itemId))) {
                  await savepoint.update(reminders).set({ fireAt: null, updatedAt: now }).where(mine);
                  return 'skipped' as const;
                }
                const delivery = deliveryOf(reminder.fireAt, now);
                await savepoint
                  .insert(notifications)
                  .values({
                    workspaceId: workspace,
                    recipientActorId: reminder.authorActorId,
                    itemId: reminder.itemId,
                    reminderId: reminder.id,
                    fireAt: reminder.fireAt,
                    sentAt: now,
                    recovered: delivery === 'recovered',
                    createdAt: now,
                  })
                  .onConflictDoNothing({ target: [notifications.workspaceId, notifications.reminderId, notifications.fireAt] });
                await savepoint
                  .update(reminders)
                  .set({ state: delivery, sentAt: now, firedFor: reminder.fireAt, updatedAt: now })
                  .where(mine);
                return delivery;
              });
              counts[outcome] += 1;
            } catch {
              counts.failed += 1;
              failedIds.push(reminder.id);
              await tx
                .update(reminders)
                .set(
                  options.lastAttempt
                    ? { state: 'failed', errorCode: DISPATCH_FAILED, attempts: sql`${reminders.attempts} + 1`, updatedAt: now }
                    : { attempts: sql`${reminders.attempts} + 1`, updatedAt: now },
                )
                .where(mine);
            }
          }
          return due.length;
        });
        if (taken < DISPATCH_BATCH_SIZE) break;
      }
      span.setAttribute(ATTRIBUTES.reminderSentCount, counts.sent);
      span.setAttribute(ATTRIBUTES.reminderRecoveredCount, counts.recovered);
      span.setAttribute(ATTRIBUTES.reminderSkippedCount, counts.skipped);
      span.setAttribute(ATTRIBUTES.reminderFailedCount, counts.failed);
      return counts;
    },
  );
}

export async function cleanupNotifications(db: Database, workspaceId: string, now: Date): Promise<number> {
  const workspace = WorkspaceId.parse(workspaceId);
  return withSpan(SPAN_NAMES.notificationCleanup, { workspace_id: workspace, session_id: NO_SESSION, feature: FEATURES.reminders }, async () => {
    const cutoff = new Date(now.getTime() - NOTIFICATION_RETENTION_DAYS * DAY_MS);
    let removed = 0;
    for (;;) {
      const batch = await inTransaction(db, async (tx) => {
        const old = tx
          .select({ id: notifications.id })
          .from(notifications)
          .where(and(eq(notifications.workspaceId, workspace), lt(notifications.createdAt, cutoff)))
          .limit(CLEANUP_BATCH_SIZE);
        const deleted = await tx
          .delete(notifications)
          .where(and(eq(notifications.workspaceId, workspace), sql`${notifications.id} in ${old}`))
          .returning({ id: notifications.id });
        return deleted.length;
      });
      removed += batch;
      if (batch < CLEANUP_BATCH_SIZE) return removed;
    }
  });
}

const WorkspaceRow = z.object({ workspaceId: WorkspaceId });

export async function workspacesWithDueReminders(db: Database, now: Date): Promise<WorkspaceId[]> {
  const rows = await inTransaction(db, (tx) =>
    tx.selectDistinct({ workspaceId: reminders.workspaceId }).from(reminders).where(dueAt(now)).orderBy(asc(reminders.workspaceId)),
  );
  return rows.map((row) => WorkspaceRow.parse(row).workspaceId);
}

export async function workspacesWithExpiredNotifications(db: Database, now: Date): Promise<WorkspaceId[]> {
  const cutoff = new Date(now.getTime() - NOTIFICATION_RETENTION_DAYS * DAY_MS);
  const rows = await inTransaction(db, (tx) =>
    tx
      .selectDistinct({ workspaceId: notifications.workspaceId })
      .from(notifications)
      .where(lt(notifications.createdAt, cutoff))
      .orderBy(asc(notifications.workspaceId)),
  );
  return rows.map((row) => WorkspaceRow.parse(row).workspaceId);
}

export class ReminderDispatchError extends Error {
  override readonly name = 'ReminderDispatchError';

  constructor() {
    super('reminders did not go out in this attempt');
  }
}
