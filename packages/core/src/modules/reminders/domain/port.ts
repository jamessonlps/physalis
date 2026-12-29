import type {
  AgentReminder,
  CreateReminderInput,
  ExecutionContextInput,
  ListNotificationsInput,
  ListNotificationsOutput,
  ListRemindersOutput,
  UnreadCountOutput,
} from '@physalis/contracts';

import type { CreateReminderResult, DeleteReminderResult, MarkNotificationsReadResult, RetryReminderResult } from './results.ts';

export interface RemindersCoreBase {
  listTaskReminderSummaries(context: ExecutionContextInput, task: string): Promise<AgentReminder[]>;
}

export interface RemindersCore extends RemindersCoreBase {
  listReminders(context: ExecutionContextInput, task: string): Promise<ListRemindersOutput>;
  createReminder(context: ExecutionContextInput, task: string, input: CreateReminderInput, idempotencyKey: string, now: Date): Promise<CreateReminderResult>;
  deleteReminder(context: ExecutionContextInput, reminderId: string, idempotencyKey: string, now: Date): Promise<DeleteReminderResult>;
  retryReminder(context: ExecutionContextInput, reminderId: string, idempotencyKey: string, now: Date): Promise<RetryReminderResult>;
  listNotifications(context: ExecutionContextInput, input: ListNotificationsInput): Promise<ListNotificationsOutput>;
  countUnreadNotifications(context: ExecutionContextInput): Promise<UnreadCountOutput>;
  markNotificationRead(context: ExecutionContextInput, notificationId: string, idempotencyKey: string, now: Date): Promise<MarkNotificationsReadResult>;
  markAllNotificationsRead(context: ExecutionContextInput, idempotencyKey: string, now: Date): Promise<MarkNotificationsReadResult>;
  markTaskNotificationsRead(context: ExecutionContextInput, task: string, idempotencyKey: string, now: Date): Promise<MarkNotificationsReadResult>;
}
