import {
  ListNotificationsOutput,
  MarkNotificationsReadResponse,
  notFound,
  Notification,
  UnreadCountOutput,
  type ExecutionContext,
  type ExecutionContextInput,
  type ListNotificationsInput,
} from '@physalis/contracts';
import { items, notifications, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, count, desc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext } from '../../../shared/domain/index.ts';
import type { MarkNotificationsReadResult } from '../domain/results.ts';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { NotificationCursorKey } from '../domain/cursor.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  MARK_ALL_NOTIFICATIONS_READ_OPERATION,
  MARK_NOTIFICATION_READ_OPERATION,
  MARK_TASK_NOTIFICATIONS_READ_OPERATION,
  normalizeListNotificationsInput,
  parseNotificationId,
} from '../domain/reminder.ts';
import { parseTaskLocator } from '../../../shared/domain/index.ts';
import { assertUserActor } from '../../../shared/persistence/index.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { findTask } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const SENT_AT_MICROSECONDS = sql<string>`to_char(${notifications.sentAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

function visibleTo(ctx: ExecutionContext) {
  return and(
    eq(notifications.workspaceId, ctx.workspaceId),
    eq(notifications.recipientActorId, ctx.actorId),
    sql`exists (select 1 from ${items} where ${items.workspaceId} = ${notifications.workspaceId} and ${items.id} = ${notifications.itemId} and ${items.archivedAt} is null and ${items.deletedAt} is null)`,
  );
}

const NotificationRow = z.object({
  id: z.uuid(),
  taskId: z.uuid(),
  taskRef: z.string(),
  taskTitle: z.string(),
  fireAt: z.date(),
  sentAt: z.date(),
  cursorAt: z.string(),
  recovered: z.boolean(),
  readAt: z.date().nullable(),
});

export async function listNotifications(db: Database, context: ExecutionContextInput, input: ListNotificationsInput): Promise<ListNotificationsOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.notificationList, spanAttributes(ctx, FEATURES.reminders), async () => {
    const query = normalizeListNotificationsInput(input);
    return inTransaction(db, async (tx) => {
      await assertUserActor(tx, ctx);
      const before =
        query.after === null ? undefined : sql`(${notifications.sentAt}, ${notifications.id}) < (${query.after.t}::timestamptz, ${query.after.id}::uuid)`;
      const rows = await tx
        .select({
          id: notifications.id,
          taskId: notifications.itemId,
          taskRef: items.ref,
          taskTitle: items.title,
          fireAt: notifications.fireAt,
          sentAt: notifications.sentAt,
          cursorAt: SENT_AT_MICROSECONDS,
          recovered: notifications.recovered,
          readAt: notifications.readAt,
        })
        .from(notifications)
        .innerJoin(items, and(eq(items.workspaceId, notifications.workspaceId), eq(items.id, notifications.itemId)))
        .where(and(visibleTo(ctx), before))
        .orderBy(desc(notifications.sentAt), desc(notifications.id))
        .limit(query.limit + 1);
      const page = rows.slice(0, query.limit).map((row) => NotificationRow.parse(row));
      const last = page.at(-1);
      const nextCursor =
        rows.length > query.limit && last !== undefined ? encodeCursor(query.queryHash, NotificationCursorKey.parse({ t: last.cursorAt, id: last.id })) : null;
      return ListNotificationsOutput.parse({
        items: page.map((row) =>
          Notification.parse({
            id: row.id,
            taskId: row.taskId,
            taskRef: row.taskRef,
            taskTitle: row.taskTitle,
            fireAt: row.fireAt.toISOString(),
            sentAt: row.sentAt.toISOString(),
            recovered: row.recovered,
            readAt: row.readAt === null ? null : row.readAt.toISOString(),
          }),
        ),
        nextCursor,
      });
    });
  });
}

export async function countUnreadNotifications(db: Database, context: ExecutionContextInput): Promise<UnreadCountOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.notificationUnreadCount, spanAttributes(ctx, FEATURES.reminders), async () =>
    inTransaction(db, async (tx) => {
      await assertUserActor(tx, ctx);
      const [row] = await tx
        .select({ unread: count() })
        .from(notifications)
        .where(and(visibleTo(ctx), isNull(notifications.readAt)));
      return UnreadCountOutput.parse(row);
    }),
  );
}

async function markRead(tx: Transaction, ctx: ExecutionContext, condition: SQL | undefined, now: Date): Promise<MarkNotificationsReadResponse> {
  const changed = await tx
    .update(notifications)
    .set({ readAt: now })
    .where(and(visibleTo(ctx), isNull(notifications.readAt), condition))
    .returning({ id: notifications.id });
  return MarkNotificationsReadResponse.parse({ marked: changed.length });
}

export function markNotificationReadOutcome(
  db: Database,
  context: ExecutionContextInput,
  notificationId: string,
  idempotencyKey: string,
  now: Date,
): Promise<MarkNotificationsReadResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.notificationRead,
      operation: MARK_NOTIFICATION_READ_OPERATION,
      normalize: () => ({ notificationId: parseNotificationId(notificationId) }),
      responseSchema: MarkNotificationsReadResponse,
      run: async (tx, ctx, request) => {
        const [found] = await tx
          .select({ id: notifications.id })
          .from(notifications)
          .where(and(visibleTo(ctx), eq(notifications.id, request.notificationId)));
        if (found === undefined) throw new DomainFailure(notFound('notification'));
        return markRead(tx, ctx, eq(notifications.id, request.notificationId), now);
      },
    },
    FEATURES.reminders,
  );
}

export function markAllNotificationsReadOutcome(
  db: Database,
  context: ExecutionContextInput,
  idempotencyKey: string,
  now: Date,
): Promise<MarkNotificationsReadResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.notificationReadAll,
      operation: MARK_ALL_NOTIFICATIONS_READ_OPERATION,
      normalize: () => ({}),
      responseSchema: MarkNotificationsReadResponse,
      run: async (tx, ctx) => markRead(tx, ctx, undefined, now),
    },
    FEATURES.reminders,
  );
}

export function markTaskNotificationsReadOutcome(
  db: Database,
  context: ExecutionContextInput,
  idOrRef: string,
  idempotencyKey: string,
  now: Date,
): Promise<MarkNotificationsReadResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.notificationRead,
      operation: MARK_TASK_NOTIFICATIONS_READ_OPERATION,
      normalize: () => {
        parseTaskLocator(idOrRef);
        return { task: idOrRef };
      },
      responseSchema: MarkNotificationsReadResponse,
      run: async (tx, ctx, request) => {
        const locator = parseTaskLocator(request.task);
        const task = await findTask(tx, ctx.workspaceId, locator.by === 'id' ? eq(items.id, locator.id) : eq(items.ref, locator.ref));
        if (task === undefined || task.archivedAt !== null) throw new DomainFailure(notFound('task'));
        return markRead(tx, ctx, eq(notifications.itemId, task.id), now);
      },
    },
    FEATURES.reminders,
  );
}
