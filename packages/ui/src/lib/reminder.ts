import { locale, m } from '@physalis/i18n';
import type { Reminder, ReminderState, ReminderTrigger } from '#lib/domain';
import { addDays, formatDateTime, formatTime, parseIsoDate } from './format';

const HALF_DAY = locale === 'pt-BR' ? null : /\s*([ap])\.?m\.?$/;

export function parseTime(text: string): string | null {
  const typed = text.trim().toLowerCase();
  const half = HALF_DAY?.exec(typed) ?? null;
  const match = /^(\d{1,2})(?:\s*[:h]\s*(\d{2})?)?$/.exec(half ? typed.slice(0, half.index) : typed);
  if (!match) return null;
  let hours = Number(match[1]);
  const minutes = match[2] === undefined ? 0 : Number(match[2]);
  if (half) {
    if (hours < 1 || hours > 12) return null;
    hours = (hours % 12) + (half[1] === 'p' ? 12 : 0);
  }
  if (hours > 23 || minutes > 59) return null;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

export function combineDateTime(dateIso: string, time: string): string {
  const [hours = 0, minutes = 0] = time.split(':').map(Number);
  const date = parseIsoDate(dateIso);
  date.setHours(hours, minutes, 0, 0);
  return date.toISOString();
}

export function reminderFireAt(trigger: ReminderTrigger, dueDate: string | null): string | null {
  if (trigger.kind === 'at') return trigger.at;
  if (dueDate === null) return null;
  return combineDateTime(addDays(dueDate, -trigger.daysBefore), trigger.time);
}

function clockText(time: string): string {
  return locale === 'pt-BR' ? time : formatTime(combineDateTime('2000-01-01', time));
}

export function describeReminderTrigger(trigger: ReminderTrigger): string {
  if (trigger.kind === 'at') return m.tasks.triggerAt({ dateTime: formatDateTime(trigger.at) });
  const time = clockText(trigger.time);
  switch (trigger.daysBefore) {
    case 0:
      return m.tasks.triggerOnDueDay({ time });
    case 1:
      return m.tasks.triggerDayBefore({ time });
    case 7:
      return m.tasks.triggerWeekBefore({ time });
    default:
      return m.tasks.triggerDaysBefore({ days: trigger.daysBefore, time });
  }
}

export const REMINDER_STATE_LABEL: Record<ReminderState, string> = {
  scheduled: m.tasks.stateScheduled,
  sent: m.tasks.stateSent,
  recovered: m.tasks.stateRecovered,
  failed: m.tasks.stateFailed,
};

export function pendingReminders(reminders: readonly Reminder[]): number {
  return reminders.filter((reminder) => reminder.state === 'scheduled').length;
}

export const REMINDER_TASK_CLOSED = m.tasks.reminderTaskClosed;
export const REMINDER_MISSING_DUE = m.tasks.reminderMissingDue;

export function reminderStateDetail(reminder: Reminder, taskClosed = false): string {
  switch (reminder.state) {
    case 'scheduled':
      if (reminder.fireAt !== null) return m.tasks.willRemindAt({ dateTime: formatDateTime(reminder.fireAt) });
      return taskClosed ? REMINDER_TASK_CLOSED : REMINDER_MISSING_DUE;
    case 'sent':
      return reminder.sentAt === null ? m.tasks.noticeSent : m.tasks.noticedAt({ dateTime: formatDateTime(reminder.sentAt) });
    case 'recovered': {
      const { fireAt, sentAt } = reminder;
      if (fireAt === null || sentAt === null) return m.tasks.noticeLate;
      const sent = formatTime(sentAt);
      return new Date(fireAt).toDateString() === new Date(sentAt).toDateString()
        ? m.tasks.recoveredSameDay({ due: formatTime(fireAt), sent })
        : m.tasks.recoveredOtherDay({ due: formatDateTime(fireAt), sent });
    }
    case 'failed':
      return reminder.error ?? m.tasks.noticeNotSent;
  }
}
