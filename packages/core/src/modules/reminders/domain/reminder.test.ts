import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  assertReminderSchedulable,
  deliveryOf,
  effectiveFireAt,
  normalizeCreateReminderInput,
  normalizeListNotificationsInput,
  parseNotificationId,
  parseReminderId,
  RECOVERED_AFTER_MS,
  reminderFireAt,
  type ReminderTaskState,
} from './reminder.ts';
import { calendarDaysBefore, zonedInstant } from '../../../shared/domain/index.ts';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { NotificationCursorKey } from './cursor.ts';

const NY = 'America/New_York';
const LISBON = 'Europe/Lisbon';
const SAO_PAULO = 'America/Sao_Paulo';
const HOUR = 60 * 60 * 1000;

const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());

function failureOf(fn: () => unknown): DomainFailure {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainFailure) return error;
    throw error;
  }
  throw new Error('did not fail');
}

const OPEN: ReminderTaskState = { dueDate: '2026-11-20', statusGroup: 'active', archived: false, deleted: false };
const DAY_BEFORE = { kind: 'before_due', daysBefore: 1, time: '09:00' } as const;

describe('[core:reminder-instant] when the trigger fires', () => {
  it('[core:reminder-instant] "at" is the instant itself, with or without an offset', () => {
    expect(iso(reminderFireAt({ kind: 'at', at: '2026-11-20T12:30:00.000Z' }, null, SAO_PAULO))).toBe('2026-11-20T12:30:00.000Z');
    expect(iso(reminderFireAt({ kind: 'at', at: '2026-11-20T09:30:00-03:00' }, '2026-11-25', NY))).toBe('2026-11-20T12:30:00.000Z');
  });

  it('[core:reminder-instant] "before_due" counts calendar days at the local time: month and year rollover, Feb 29 and seven days', () => {
    expect(iso(reminderFireAt(DAY_BEFORE, '2026-03-01', SAO_PAULO))).toBe('2026-02-28T12:00:00.000Z');
    expect(iso(reminderFireAt(DAY_BEFORE, '2028-03-01', SAO_PAULO))).toBe('2028-02-29T12:00:00.000Z');
    expect(iso(reminderFireAt(DAY_BEFORE, '2027-01-01', SAO_PAULO))).toBe('2026-12-31T12:00:00.000Z');
    expect(iso(reminderFireAt({ kind: 'before_due', daysBefore: 7, time: '18:45' }, '2026-11-03', SAO_PAULO))).toBe('2026-10-27T21:45:00.000Z');
    expect(iso(reminderFireAt({ kind: 'before_due', daysBefore: 0, time: '00:00' }, '2026-11-03', SAO_PAULO))).toBe('2026-11-03T03:00:00.000Z');
    expect(calendarDaysBefore('2028-03-01', 366)).toBe('2027-03-01');
  });

  it('[core:reminder-instant] without a due date, "before_due" is null', () => {
    expect(reminderFireAt(DAY_BEFORE, null, SAO_PAULO)).toBeNull();
    expect(effectiveFireAt(DAY_BEFORE, { ...OPEN, dueDate: null }, SAO_PAULO)).toBeNull();
  });

  it('[core:reminder-instant] a closed, archived or deleted task is null; an open or not-started one gets the trigger\'s instant', () => {
    const at = { kind: 'at', at: '2026-11-20T12:30:00.000Z' } as const;
    expect(iso(effectiveFireAt(at, OPEN, SAO_PAULO))).toBe('2026-11-20T12:30:00.000Z');
    expect(iso(effectiveFireAt(DAY_BEFORE, { ...OPEN, statusGroup: 'not_started' }, SAO_PAULO))).toBe('2026-11-19T12:00:00.000Z');
    expect(effectiveFireAt(at, { ...OPEN, statusGroup: 'closed' }, SAO_PAULO)).toBeNull();
    expect(effectiveFireAt(at, { ...OPEN, archived: true }, SAO_PAULO)).toBeNull();
    expect(effectiveFireAt(DAY_BEFORE, { ...OPEN, deleted: true }, SAO_PAULO)).toBeNull();
  });
});

describe('[core:reminder-dst] the profile\'s time zone and daylight saving time', () => {
  it('[core:reminder-dst] America/New_York: the skipped hour moves to after the gap and the repeated hour takes the first occurrence', () => {
    expect(iso(zonedInstant('2026-03-08', '02:30', NY))).toBe('2026-03-08T07:30:00.000Z');
    expect(iso(zonedInstant('2026-03-08', '03:30', NY))).toBe('2026-03-08T07:30:00.000Z');
    expect(iso(zonedInstant('2026-03-08', '01:59', NY))).toBe('2026-03-08T06:59:00.000Z');
    expect(iso(zonedInstant('2026-11-01', '01:30', NY))).toBe('2026-11-01T05:30:00.000Z');
    expect(iso(zonedInstant('2026-11-01', '02:00', NY))).toBe('2026-11-01T07:00:00.000Z');
  });

  it('[core:reminder-dst] Europe/Lisbon: the March gap and the October repeat', () => {
    expect(iso(zonedInstant('2026-03-29', '01:30', LISBON))).toBe('2026-03-29T01:30:00.000Z');
    expect(iso(zonedInstant('2026-03-29', '00:30', LISBON))).toBe('2026-03-29T00:30:00.000Z');
    expect(iso(zonedInstant('2026-10-25', '01:30', LISBON))).toBe('2026-10-25T00:30:00.000Z');
    expect(iso(zonedInstant('2026-07-01', '09:00', LISBON))).toBe('2026-07-01T08:00:00.000Z');
  });

  it('[core:reminder-dst] the change day has 23 h in spring and 25 h in autumn', () => {
    const span = (from: string, to: string, timeZone: string) => zonedInstant(to, '00:00', timeZone).getTime() - zonedInstant(from, '00:00', timeZone).getTime();
    expect(span('2026-03-08', '2026-03-09', NY)).toBe(23 * HOUR);
    expect(span('2026-11-01', '2026-11-02', NY)).toBe(25 * HOUR);
    expect(span('2026-03-29', '2026-03-30', LISBON)).toBe(23 * HOUR);
    expect(span('2026-10-25', '2026-10-26', LISBON)).toBe(25 * HOUR);
    expect(span('2026-11-14', '2026-11-15', NY)).toBe(24 * HOUR);
  });

  it('[core:reminder-dst] "1 day before at 09:00" across the change keeps the wall-clock time', () => {
    expect(iso(reminderFireAt(DAY_BEFORE, '2026-03-08', NY))).toBe('2026-03-07T14:00:00.000Z');
    expect(iso(reminderFireAt(DAY_BEFORE, '2026-03-09', NY))).toBe('2026-03-08T13:00:00.000Z');
    expect(iso(reminderFireAt(DAY_BEFORE, '2026-11-02', NY))).toBe('2026-11-01T14:00:00.000Z');
    expect(iso(reminderFireAt(DAY_BEFORE, '2026-03-30', LISBON))).toBe('2026-03-29T08:00:00.000Z');
  });

  it('[core:reminder-dst] America/Sao_Paulo, with no daylight saving time, is UTC−3 all year', () => {
    expect(iso(zonedInstant('2026-01-15', '09:00', SAO_PAULO))).toBe('2026-01-15T12:00:00.000Z');
    expect(iso(zonedInstant('2026-11-15', '09:00', SAO_PAULO))).toBe('2026-11-15T12:00:00.000Z');
  });

  it('[core:reminder-dst] an unknown time zone throws RangeError, with no silent fallback', () => {
    expect(() => zonedInstant('2026-11-15', '09:00', 'Mars/Olympus')).toThrow(RangeError);
    expect(() => reminderFireAt(DAY_BEFORE, '2026-11-15', 'Mars/Olympus')).toThrow(RangeError);
  });
});

describe('[core:reminder-rules] delivery, refusals and ids', () => {
  const fireAt = new Date('2026-11-20T12:00:00.000Z');

  it('[core:reminder-rules] a delay of up to 10 min is sent; above that, recovered; early delivery never counts as a negative delay', () => {
    expect(RECOVERED_AFTER_MS).toBe(600_000);
    expect(deliveryOf(fireAt, fireAt)).toBe('sent');
    expect(deliveryOf(fireAt, new Date(fireAt.getTime() + RECOVERED_AFTER_MS))).toBe('sent');
    expect(deliveryOf(fireAt, new Date(fireAt.getTime() + RECOVERED_AFTER_MS + 1))).toBe('recovered');
    expect(deliveryOf(fireAt, new Date(fireAt.getTime() - HOUR))).toBe('sent');
  });

  it('[core:reminder-rules] an instant already past is in_the_past on the trigger path, without the value', () => {
    const at = '2026-11-20T11:59:00.000Z';
    const past = failureOf(() => assertReminderSchedulable({ kind: 'at', at }, null, SAO_PAULO, fireAt));
    expect(past.error).toEqual({ kind: 'validation', issues: [{ path: ['trigger', 'at'], code: 'in_the_past' }] });
    expect(past.message).not.toContain('2026');
    const now = failureOf(() => assertReminderSchedulable({ kind: 'at', at: fireAt.toISOString() }, null, SAO_PAULO, fireAt));
    expect(now.error).toEqual({ kind: 'validation', issues: [{ path: ['trigger', 'at'], code: 'in_the_past' }] });
    const beforeDue = failureOf(() => assertReminderSchedulable(DAY_BEFORE, '2026-11-20', SAO_PAULO, fireAt));
    expect(beforeDue.error).toEqual({ kind: 'validation', issues: [{ path: ['trigger', 'time'], code: 'in_the_past' }] });
    expect(beforeDue.message).not.toContain('09:00');
  });

  it('[core:reminder-rules] before_due without a due date is due_date_required in trigger', () => {
    const failure = failureOf(() => assertReminderSchedulable(DAY_BEFORE, null, SAO_PAULO, fireAt));
    expect(failure.error).toEqual({ kind: 'validation', issues: [{ path: ['trigger'], code: 'due_date_required' }] });
  });

  it('[core:reminder-rules] a future instant passes and returns the trigger\'s instant', () => {
    expect(iso(assertReminderSchedulable(DAY_BEFORE, '2026-11-25', SAO_PAULO, fireAt))).toBe('2026-11-24T12:00:00.000Z');
  });

  it('[core:reminder-rules] the create request puts the instant in UTC and refuses an invalid trigger under trigger', () => {
    expect(normalizeCreateReminderInput('TASK-1', { kind: 'at', at: '2026-11-20T09:30:00-03:00' })).toEqual({
      task: 'TASK-1',
      trigger: { kind: 'at', at: '2026-11-20T12:30:00.000Z' },
    });
    expect(normalizeCreateReminderInput('TASK-1', DAY_BEFORE)).toEqual({ task: 'TASK-1', trigger: DAY_BEFORE });
    const failure = failureOf(() => normalizeCreateReminderInput('TASK-1', { kind: 'before_due', daysBefore: 1, time: '9:5' }));
    expect(failure.error).toEqual({ kind: 'validation', issues: [{ path: ['trigger', 'time'], code: 'invalid_format' }] });
  });

  it('[core:reminder-rules] invalid reminder and notification ids are validation on their own path', () => {
    expect(failureOf(() => parseReminderId('x')).error).toEqual({ kind: 'validation', issues: [{ path: ['reminderId'], code: 'invalid_format' }] });
    expect(failureOf(() => parseNotificationId('x')).error).toEqual({
      kind: 'validation',
      issues: [{ path: ['notificationId'], code: 'invalid_format' }],
    });
  });

  it('[core:reminder-rules] the notifications page: default limit, our cursor and a tampered cursor', () => {
    const first = normalizeListNotificationsInput({});
    expect(first).toMatchObject({ limit: 50, after: null });
    const key = NotificationCursorKey.parse({ t: '2026-11-20T12:00:00.000000Z', id: '019a0000-0000-7000-8000-000000002200' });
    const cursor = encodeCursor(first.queryHash, key);
    expect(normalizeListNotificationsInput({ limit: 10, cursor }).after).toEqual(key);
    expect(failureOf(() => normalizeListNotificationsInput({ cursor: 'tampered' })).error).toEqual({
      kind: 'validation',
      issues: [{ path: ['cursor'], code: 'invalid_cursor' }],
    });
  });
});
