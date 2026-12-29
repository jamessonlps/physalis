import type { ReminderTrigger as ApiReminderTrigger, Reminder as ApiReminder } from '@physalis/contracts';
import type { ReminderTrigger, Reminder } from '@physalis/ui';

import { REMINDER_FAILED_TEXT } from '../presenters/reminders';

export function toReminderTrigger(trigger: ApiReminderTrigger): ReminderTrigger {
  return trigger.kind === 'at' ? { kind: 'at', at: trigger.at } : { kind: 'before-due', daysBefore: trigger.daysBefore, time: trigger.time };
}

export function toReminder(reminder: ApiReminder): Reminder {
  return {
    id: reminder.id,
    trigger: toReminderTrigger(reminder.trigger),
    fireAt: reminder.fireAt,
    state: reminder.state,
    sentAt: reminder.sentAt,
    error: reminder.errorCode === null ? null : REMINDER_FAILED_TEXT,
  };
}
