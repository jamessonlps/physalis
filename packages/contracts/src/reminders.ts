import './zod-runtime.ts';
import { z } from 'zod';
import { Cursor } from './cursor.ts';
import { NotificationId, ReminderId, TaskId, TaskRef } from './ids.ts';
import { IsoDateTime } from './tasks.ts';

export const REMINDER_STATES = ['scheduled', 'sent', 'recovered', 'failed'] as const;
export const ReminderState = z.enum(REMINDER_STATES);
export type ReminderState = z.infer<typeof ReminderState>;

export const REMINDER_ERROR_CODES = ['dispatch_failed'] as const;
export const ReminderErrorCode = z.enum(REMINDER_ERROR_CODES);
export type ReminderErrorCode = z.infer<typeof ReminderErrorCode>;

export const REMINDER_DAYS_BEFORE_MAX = 365;

export const REMINDER_TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export const ReminderTime = z.string().regex(REMINDER_TIME_PATTERN);

export const BeforeDueReminderTrigger = z.strictObject({
  kind: z.literal('before_due'),
  daysBefore: z.int().min(0).max(REMINDER_DAYS_BEFORE_MAX),
  time: ReminderTime,
});

export const AtReminderTrigger = z.strictObject({
  kind: z.literal('at'),
  at: z.iso.datetime({ offset: true }),
});

export const ReminderTrigger = z.discriminatedUnion('kind', [BeforeDueReminderTrigger, AtReminderTrigger]);
export type ReminderTrigger = z.infer<typeof ReminderTrigger>;

export const CreateReminderInput = ReminderTrigger;
export type CreateReminderInput = z.input<typeof CreateReminderInput>;

export const Reminder = z.object({
  id: ReminderId,
  taskId: TaskId,
  trigger: ReminderTrigger,
  fireAt: IsoDateTime.nullable(),
  state: ReminderState,
  sentAt: IsoDateTime.nullable(),
  errorCode: ReminderErrorCode.nullable(),
});
export type Reminder = z.infer<typeof Reminder>;

export const CreateReminderResponse = Reminder;
export type CreateReminderResponse = Reminder;

export const RetryReminderResponse = Reminder;
export type RetryReminderResponse = Reminder;

export const ListRemindersOutput = z.object({ items: z.array(Reminder) });
export type ListRemindersOutput = z.infer<typeof ListRemindersOutput>;

export const DeleteReminderResponse = z.object({ id: ReminderId });
export type DeleteReminderResponse = z.infer<typeof DeleteReminderResponse>;

export const Notification = z.object({
  id: NotificationId,
  taskId: TaskId,
  taskRef: TaskRef,
  taskTitle: z.string(),
  fireAt: IsoDateTime,
  sentAt: IsoDateTime,
  recovered: z.boolean(),
  readAt: IsoDateTime.nullable(),
});
export type Notification = z.infer<typeof Notification>;

export const NOTIFICATIONS_LIMIT_DEFAULT = 50;
export const NOTIFICATIONS_LIMIT_MAX = 100;

export const ListNotificationsInput = z.object({
  limit: z.int().min(1).max(NOTIFICATIONS_LIMIT_MAX).default(NOTIFICATIONS_LIMIT_DEFAULT),
  cursor: Cursor.optional(),
});
export type ListNotificationsInput = z.input<typeof ListNotificationsInput>;
export type ParsedListNotificationsInput = z.output<typeof ListNotificationsInput>;

export const ListNotificationsOutput = z.object({ items: z.array(Notification), nextCursor: Cursor.nullable() });
export type ListNotificationsOutput = z.infer<typeof ListNotificationsOutput>;

export const UnreadCountOutput = z.object({ unread: z.int().min(0) });
export type UnreadCountOutput = z.infer<typeof UnreadCountOutput>;

export const MarkNotificationsReadResponse = z.object({ marked: z.int().min(0) });
export type MarkNotificationsReadResponse = z.infer<typeof MarkNotificationsReadResponse>;
