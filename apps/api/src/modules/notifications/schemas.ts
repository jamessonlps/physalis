import {
  AtReminderTrigger,
  BeforeDueReminderTrigger,
  DeleteReminderResponse,
  ListNotificationsOutput,
  MarkNotificationsReadResponse,
  Notification,
  Reminder,
  UnreadCountOutput,
} from '@physalis/contracts';
import { z } from '@hono/zod-openapi';

export const ReminderTriggerSchema = z
  .discriminatedUnion('kind', [BeforeDueReminderTrigger.extend({}).openapi('BeforeDueReminderTrigger'), AtReminderTrigger.extend({}).openapi('AtReminderTrigger')])
  .openapi('ReminderTrigger');

export const ReminderSchema = Reminder.extend({ trigger: ReminderTriggerSchema }).openapi('Reminder');

export const ListRemindersOutputSchema = z.object({ items: z.array(ReminderSchema) }).openapi('ListRemindersOutput');

export const DeleteReminderResponseSchema = DeleteReminderResponse.extend({}).openapi('DeleteReminderResponse');

export const NotificationSchema = Notification.extend({}).openapi('Notification');

export const ListNotificationsOutputSchema = ListNotificationsOutput.extend({ items: z.array(NotificationSchema) }).openapi('ListNotificationsOutput');

export const UnreadCountOutputSchema = UnreadCountOutput.extend({}).openapi('UnreadCountOutput');

export const MarkNotificationsReadResponseSchema = MarkNotificationsReadResponse.extend({}).openapi('MarkNotificationsReadResponse');
