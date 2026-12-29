import {
  CreateReminderInput,
  ListNotificationsInput,
  NotificationId,
  ReminderId,
  validation,
  type ReminderTrigger,
  type StatusGroup,
} from '@physalis/contracts';
import { decodeCursor } from '../../../shared/domain/index.ts';
import { NotificationCursorKey } from './cursor.ts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { requestHash } from '../../../shared/domain/index.ts';
import { zonedInstant, calendarDaysBefore } from '../../../shared/domain/index.ts';

export const CREATE_REMINDER_OPERATION = 'create_reminder';
export const DELETE_REMINDER_OPERATION = 'delete_reminder';
export const RETRY_REMINDER_OPERATION = 'retry_reminder';
export const MARK_NOTIFICATION_READ_OPERATION = 'mark_notification_read';
export const MARK_ALL_NOTIFICATIONS_READ_OPERATION = 'mark_all_notifications_read';
export const MARK_TASK_NOTIFICATIONS_READ_OPERATION = 'mark_task_notifications_read';
export const ADD_REMINDER_OPERATION = 'add_reminder';
export const REMOVE_REMINDER_OPERATION = 'remove_reminder';

export const RECOVERED_AFTER_MS = 10 * 60 * 1000;
export const NOTIFICATION_RETENTION_DAYS = 90;
export const DISPATCH_FAILED = 'dispatch_failed';

export function reminderFireAt(trigger: ReminderTrigger, dueDate: string | null, timeZone: string): Date | null {
  if (trigger.kind === 'at') return new Date(trigger.at);
  if (dueDate === null) return null;
  return zonedInstant(calendarDaysBefore(dueDate, trigger.daysBefore), trigger.time, timeZone);
}

export interface ReminderTaskState {
  readonly dueDate: string | null;
  readonly statusGroup: StatusGroup;
  readonly archived: boolean;
  readonly deleted: boolean;
}

export function remindersApply(task: Omit<ReminderTaskState, 'dueDate'>): boolean {
  return task.statusGroup !== 'closed' && !task.archived && !task.deleted;
}

export function effectiveFireAt(trigger: ReminderTrigger, task: ReminderTaskState, timeZone: string): Date | null {
  return remindersApply(task) ? reminderFireAt(trigger, task.dueDate, timeZone) : null;
}

export function deliveryOf(fireAt: Date, now: Date): 'sent' | 'recovered' {
  const delay = Math.max(0, now.getTime() - fireAt.getTime());
  return delay > RECOVERED_AFTER_MS ? 'recovered' : 'sent';
}

export type NormalizedCreateReminder = {
  readonly task: string;
  readonly trigger: ReminderTrigger;
};

export function normalizeCreateReminderInput(task: string, value: unknown): NormalizedCreateReminder {
  const parsed = parseOrFail(CreateReminderInput, value, ['trigger']);
  const trigger: ReminderTrigger = parsed.kind === 'at' ? { kind: 'at', at: new Date(parsed.at).toISOString() } : parsed;
  return { task, trigger };
}

export function assertReminderSchedulable(trigger: ReminderTrigger, dueDate: string | null, timeZone: string, now: Date): Date {
  const fireAt = reminderFireAt(trigger, dueDate, timeZone);
  if (fireAt === null) throw new DomainFailure(validation([{ path: ['trigger'], code: 'due_date_required' }]));
  if (fireAt.getTime() <= now.getTime()) {
    throw new DomainFailure(validation([{ path: ['trigger', trigger.kind === 'at' ? 'at' : 'time'], code: 'in_the_past' }]));
  }
  return fireAt;
}

export function parseReminderId(value: unknown): ReminderId {
  return parseOrFail(ReminderId, value, ['reminderId']);
}

export function parseNotificationId(value: unknown): NotificationId {
  return parseOrFail(NotificationId, value, ['notificationId']);
}

export const LIST_NOTIFICATIONS_OPERATION = 'list_notifications';

export interface NormalizedListNotifications {
  readonly limit: number;
  readonly after: NotificationCursorKey | null;
  readonly queryHash: string;
}

export function normalizeListNotificationsInput(value: unknown): NormalizedListNotifications {
  const parsed = parseOrFail(ListNotificationsInput, value);
  const queryHash = requestHash(LIST_NOTIFICATIONS_OPERATION, {});
  const after = parsed.cursor === undefined ? null : decodeCursor(parsed.cursor, queryHash, NotificationCursorKey);
  return { limit: parsed.limit, after, queryHash };
}
