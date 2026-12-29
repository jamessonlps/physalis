import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, pgTable, text, time, unique, uuid } from 'drizzle-orm/pg-core';
import { code, createdAt, primaryId, timestampTz, workspaceId } from './columns.ts';
import { itemType, reminderState, reminderTriggerKind } from './enums.ts';
import { actors } from './identity.ts';
import { items } from './items.ts';

export const reminders = pgTable(
  'reminders',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    itemId: uuid('item_id').notNull(),
    itemType: itemType('item_type').notNull().default('task'),
    authorActorId: uuid('author_actor_id').notNull(),
    triggerKind: reminderTriggerKind('trigger_kind').notNull(),
    daysBefore: integer('days_before'),
    timeOfDay: time('time_of_day'),
    at: timestampTz('at'),
    fireAt: timestampTz('fire_at'),
    firedFor: timestampTz('fired_for'),
    state: reminderState('state').notNull().default('scheduled'),
    sentAt: timestampTz('sent_at'),
    attempts: integer('attempts').notNull().default(0),
    errorCode: text('error_code'),
    createdAt: createdAt(),
    updatedAt: timestampTz('updated_at').notNull().defaultNow(),
    deletedAt: timestampTz('deleted_at'),
  },
  (t) => [
    foreignKey({
      name: 'reminders_item_fk',
      columns: [t.workspaceId, t.itemId, t.itemType],
      foreignColumns: [items.workspaceId, items.id, items.type],
    }),
    foreignKey({
      name: 'reminders_author_fk',
      columns: [t.workspaceId, t.authorActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    unique('reminders_workspace_id_unique').on(t.workspaceId, t.id),
    index('reminders_due_idx')
      .on(t.fireAt)
      .where(sql`${t.state} = 'scheduled' and ${t.deletedAt} is null and ${t.fireAt} is not null`),
    index('reminders_item_idx').on(t.workspaceId, t.itemId),
    check('reminders_item_type_check', sql`${t.itemType} = 'task'`),
    check(
      'reminders_trigger_check',
      sql`(${t.triggerKind} = 'before_due' and ${t.daysBefore} is not null and ${t.timeOfDay} is not null and ${t.at} is null)
        or (${t.triggerKind} = 'at' and ${t.at} is not null and ${t.daysBefore} is null and ${t.timeOfDay} is null)`,
    ),
    check('reminders_days_before_check', sql`${t.daysBefore} between 0 and 365`),
    check('reminders_attempts_check', sql`${t.attempts} >= 0`),
    check('reminders_error_code_check', code(t.errorCode)),
    check(
      'reminders_state_check',
      sql`(${t.state} = 'scheduled' and ${t.sentAt} is null and ${t.errorCode} is null)
        or (${t.state} in ('sent', 'recovered') and ${t.sentAt} is not null and ${t.firedFor} is not null and ${t.errorCode} is null)
        or (${t.state} = 'failed' and ${t.errorCode} is not null)`,
    ),
  ],
);

export const notifications = pgTable(
  'notifications',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    recipientActorId: uuid('recipient_actor_id').notNull(),
    itemId: uuid('item_id').notNull(),
    reminderId: uuid('reminder_id').notNull(),
    fireAt: timestampTz('fire_at').notNull(),
    sentAt: timestampTz('sent_at').notNull(),
    recovered: boolean('recovered').notNull(),
    readAt: timestampTz('read_at'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'notifications_recipient_fk',
      columns: [t.workspaceId, t.recipientActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    foreignKey({
      name: 'notifications_item_fk',
      columns: [t.workspaceId, t.itemId],
      foreignColumns: [items.workspaceId, items.id],
    }),
    foreignKey({
      name: 'notifications_reminder_fk',
      columns: [t.workspaceId, t.reminderId],
      foreignColumns: [reminders.workspaceId, reminders.id],
    }),
    unique('notifications_workspace_id_unique').on(t.workspaceId, t.id),
    unique('notifications_reminder_fire_unique').on(t.workspaceId, t.reminderId, t.fireAt),
    index('notifications_recipient_idx').on(t.workspaceId, t.recipientActorId, t.sentAt, t.id),
    index('notifications_unread_idx')
      .on(t.workspaceId, t.recipientActorId, t.itemId)
      .where(sql`${t.readAt} is null`),
    index('notifications_created_idx').on(t.createdAt),
  ],
);
