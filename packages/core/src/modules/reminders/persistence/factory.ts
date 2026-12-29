import { createReminderOutcome, deleteReminderOutcome, listReminders, listTaskReminderSummaries, retryReminderOutcome } from './reminders.ts';
import { countUnreadNotifications, listNotifications, markAllNotificationsReadOutcome, markNotificationReadOutcome, markTaskNotificationsReadOutcome } from './notifications.ts';
import type { RemindersCore } from '../domain/port.ts';
import type { CoreDeps } from '../../../shared/persistence/index.ts';

export function createRemindersCore({ db }: Pick<CoreDeps, 'db'>): RemindersCore {
  return {
    listReminders: (context, task) => listReminders(db, context, task),
    listTaskReminderSummaries: (context, task) => listTaskReminderSummaries(db, context, task),
    createReminder: (context, task, input, idempotencyKey, now) => createReminderOutcome(db, context, task, input, idempotencyKey, now),
    deleteReminder: (context, reminderId, idempotencyKey, now) => deleteReminderOutcome(db, context, reminderId, idempotencyKey, now),
    retryReminder: (context, reminderId, idempotencyKey, now) => retryReminderOutcome(db, context, reminderId, idempotencyKey, now),
    listNotifications: (context, input) => listNotifications(db, context, input),
    countUnreadNotifications: (context) => countUnreadNotifications(db, context),
    markNotificationRead: (context, notificationId, idempotencyKey, now) => markNotificationReadOutcome(db, context, notificationId, idempotencyKey, now),
    markAllNotificationsRead: (context, idempotencyKey, now) => markAllNotificationsReadOutcome(db, context, idempotencyKey, now),
    markTaskNotificationsRead: (context, task, idempotencyKey, now) => markTaskNotificationsReadOutcome(db, context, task, idempotencyKey, now),
  };
}
