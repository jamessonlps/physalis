import { describe, expect, it } from 'vitest';

import type { Reminder } from '#lib/domain';

import {
  REMINDER_MISSING_DUE,
  REMINDER_TASK_CLOSED,
  describeReminderTrigger,
  parseTime,
  reminderFireAt,
  reminderStateDetail,
} from './reminder';
import { formatDateTime, formatTime } from './format';

describe('parseTime', () => {
  it('accepts common forms and normalizes to HH:MM', () => {
    expect(parseTime('9')).toBe('09:00');
    expect(parseTime('9h')).toBe('09:00');
    expect(parseTime('9h30')).toBe('09:30');
    expect(parseTime('14:05')).toBe('14:05');
    expect(parseTime('25:00')).toBeNull();
    expect(parseTime('abc')).toBeNull();
  });
});

describe('reminderFireAt', () => {
  it('counts the days before the due date and depends on it', () => {
    const fire = reminderFireAt({ kind: 'before-due', daysBefore: 1, time: '09:00' }, '2026-10-28');
    expect(fire === null ? null : new Date(fire).getDate()).toBe(27);
    expect(reminderFireAt({ kind: 'before-due', daysBefore: 1, time: '09:00' }, null)).toBeNull();
  });

  it('uses the chosen date when the trigger is a date and a time', () => {
    expect(reminderFireAt({ kind: 'at', at: '2026-10-30T12:00:00.000Z' }, null)).toBe('2026-10-30T12:00:00.000Z');
  });
});

describe('describeReminderTrigger', () => {
  it('describes the trigger', () => {
    expect(describeReminderTrigger({ kind: 'before-due', daysBefore: 0, time: '09:00' })).toBe('On the due date, at 9:00 AM');
    expect(describeReminderTrigger({ kind: 'before-due', daysBefore: 7, time: '08:30' })).toBe('1 week before the due date, at 8:30 AM');
    expect(describeReminderTrigger({ kind: 'before-due', daysBefore: 2, time: '09:00' })).toBe('2 days before the due date, at 9:00 AM');
  });
});

describe('reminderStateDetail', () => {
  const scheduled: Reminder = {
    id: 'rem-1',
    trigger: { kind: 'before-due', daysBefore: 1, time: '09:00' },
    fireAt: '2026-10-28T12:00:00.000Z',
    state: 'scheduled',
    sentAt: null,
    error: null,
  };

  it('[ui:reminder-closed-task] a scheduled reminder with no time says why: the closed task or the missing due date', () => {
    expect(REMINDER_TASK_CLOSED).toBe('The task is closed. The reminder applies again when it is reopened.');
    expect(REMINDER_MISSING_DUE).toBe('The task needs a due date to know when to remind you.');
    expect(reminderStateDetail(scheduled)).toBe(`Reminds you on ${formatDateTime(scheduled.fireAt ?? '')}.`);
    expect(reminderStateDetail(scheduled, true)).toBe(`Reminds you on ${formatDateTime(scheduled.fireAt ?? '')}.`);
    const withoutFire: Reminder = { ...scheduled, fireAt: null };
    expect(reminderStateDetail(withoutFire, true)).toBe(REMINDER_TASK_CLOSED);
    expect(reminderStateDetail(withoutFire, false)).toBe(REMINDER_MISSING_DUE);
    expect(reminderStateDetail(withoutFire)).toBe(REMINDER_MISSING_DUE);
  });

  it('[ui:reminder-closed-task] the other states do not change when the task is closed', () => {
    const sent: Reminder = { ...scheduled, state: 'sent', sentAt: '2026-10-28T12:00:04.000Z' };
    const sentWithoutTime: Reminder = { ...sent, sentAt: null };
    const sameDay: Reminder = { ...scheduled, state: 'recovered', sentAt: '2026-10-28T13:12:00.000Z' };
    const otherDay: Reminder = { ...scheduled, state: 'recovered', fireAt: '2026-10-20T12:00:00.000Z', sentAt: '2026-10-28T13:12:00.000Z' };
    const recoveredWithoutTimes: Reminder = { ...scheduled, state: 'recovered', fireAt: null, sentAt: null };
    const failed: Reminder = { ...scheduled, state: 'failed', error: "The service didn't respond." };
    const failedWithoutError: Reminder = { ...failed, error: null };
    for (const closed of [false, true]) {
      expect(reminderStateDetail(sent, closed)).toBe(`Reminded you on ${formatDateTime('2026-10-28T12:00:04.000Z')}.`);
      expect(reminderStateDetail(sentWithoutTime, closed)).toBe('Reminder sent.');
      expect(reminderStateDetail(sameDay, closed)).toBe(
        `Should have reminded you at ${formatTime('2026-10-28T12:00:00.000Z')}, but the laptop was asleep. The reminder went out at ${formatTime('2026-10-28T13:12:00.000Z')}, when it woke up.`,
      );
      expect(reminderStateDetail(otherDay, closed)).toBe(
        `Should have reminded you on ${formatDateTime('2026-10-20T12:00:00.000Z')}, but the laptop was asleep. The reminder went out at ${formatTime('2026-10-28T13:12:00.000Z')}, when it woke up.`,
      );
      expect(reminderStateDetail(recoveredWithoutTimes, closed)).toBe('The reminder went out late, when the laptop woke up.');
      expect(reminderStateDetail(failed, closed)).toBe("The service didn't respond.");
      expect(reminderStateDetail(failedWithoutError, closed)).toBe("The reminder didn't go out.");
    }
  });
});
