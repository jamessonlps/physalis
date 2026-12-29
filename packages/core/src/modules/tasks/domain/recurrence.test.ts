import type { Recurrence } from '@physalis/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  anchorDayFor,
  nextOccurrenceDate,
  normalizeSetTaskRecurrenceInput,
  occurrenceBase,
  publicRecurrence,
  sameRecurrence,
  shiftedStartDate,
  SET_TASK_RECURRENCE_OPERATION,
  toStoredRecurrence,
} from './recurrence.ts';
import { localDate } from '../../../shared/domain/index.ts';
import { activityChanges, activityDetail } from './task-activity.ts';
import { requestHash } from '../../../shared/domain/index.ts';

const TASK = '018f4e9a-7c1b-7cc3-8d2e-6f1a2b3c4d5e';
const daily = { rule: { kind: 'daily' }, from: 'due' } as const;
const monthly = { rule: { kind: 'monthly' } } as const;
const everyN = (interval: number) => ({ rule: { kind: 'every_n_days', interval } }) as const;
const weekly = (...weekdays: number[]) => ({ rule: { kind: 'weekly', weekdays } }) as const;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('[core:recurrence-next-date] the date of the next occurrence', () => {
  it('daily, every N and weekly count from the base, with month and year rollover', () => {
    expect(nextOccurrenceDate(daily, null, '2026-11-17', '2026-11-17')).toBe('2026-11-18');
    expect(nextOccurrenceDate(daily, null, '2026-12-31', '2026-12-31')).toBe('2027-01-01');
    expect(nextOccurrenceDate(everyN(3), null, '2026-01-30', '2026-01-30')).toBe('2026-02-02');
    expect(nextOccurrenceDate(everyN(365), null, '2026-03-01', '2026-03-01')).toBe('2027-03-01');
    expect(nextOccurrenceDate(weekly(1, 4), null, '2026-11-17', '2026-11-17')).toBe('2026-11-19');
    expect(nextOccurrenceDate(weekly(2), null, '2026-11-17', '2026-11-17')).toBe('2026-11-24');
    expect(nextOccurrenceDate(weekly(0), null, '2026-12-29', '2026-12-29')).toBe('2027-01-03');
  });

  it('leap year: Feb 28 goes to Feb 29 in 2028 and to Mar 1 in 2027', () => {
    expect(nextOccurrenceDate(daily, null, '2028-02-28', '2028-02-28')).toBe('2028-02-29');
    expect(nextOccurrenceDate(daily, null, '2027-02-28', '2027-02-28')).toBe('2027-03-01');
    expect(nextOccurrenceDate(everyN(2), null, '2028-02-28', '2028-02-28')).toBe('2028-03-01');
  });

  it('the base: the due date in from due (without a due date, today) and today in from closed', () => {
    expect(occurrenceBase({ from: 'due' }, '2026-11-10', '2026-11-17')).toBe('2026-11-10');
    expect(occurrenceBase({ from: 'due' }, null, '2026-11-17')).toBe('2026-11-17');
    expect(occurrenceBase({ from: 'closed' }, '2026-11-10', '2026-11-17')).toBe('2026-11-17');
    expect(nextOccurrenceDate(daily, null, occurrenceBase(daily, null, '2026-11-17'), '2026-11-17')).toBe('2026-11-18');
  });

  it('a future one does not change; an overdue one advances to the first date of the rule from today, today inclusive', () => {
    expect(nextOccurrenceDate(daily, null, '2026-12-01', '2026-11-17')).toBe('2026-12-02');
    expect(nextOccurrenceDate(daily, null, '2026-10-01', '2026-11-17')).toBe('2026-11-17');
    expect(nextOccurrenceDate(everyN(4), null, '2026-11-01', '2026-11-17')).toBe('2026-11-17');
    expect(nextOccurrenceDate(everyN(4), null, '2026-11-01', '2026-11-18')).toBe('2026-11-21');
    expect(nextOccurrenceDate(weekly(1), null, '2026-10-05', '2026-11-17')).toBe('2026-11-23');
    expect(nextOccurrenceDate(weekly(2, 5), null, '2026-10-05', '2026-11-17')).toBe('2026-11-17');
    expect(nextOccurrenceDate(monthly, 10, '2026-08-10', '2026-11-17')).toBe('2026-12-10');
    expect(nextOccurrenceDate(monthly, 20, '2026-08-20', '2026-11-17')).toBe('2026-11-20');
    expect(nextOccurrenceDate(monthly, 17, '2026-08-17', '2026-11-17')).toBe('2026-11-17');
  });

  it('a due date from years ago is computed in closed form, without a step per day', () => {
    const utc = vi.spyOn(Date, 'UTC');
    expect(nextOccurrenceDate(everyN(1), null, '1950-01-01', '2026-11-17')).toBe('2026-11-17');
    expect(nextOccurrenceDate(everyN(7), null, '1950-01-02', '2026-11-17')).toBe('2026-11-23');
    expect(nextOccurrenceDate(weekly(3), null, '1950-01-02', '2026-11-17')).toBe('2026-11-18');
    expect(nextOccurrenceDate(monthly, 31, '1950-01-31', '2026-11-17')).toBe('2026-11-30');
    expect(utc.mock.calls.length).toBeLessThan(40);
  });
});

describe('[core:recurrence-monthly-anchor] anchor of the day of the month', () => {
  it('anchor 31 passes through the short months and returns to the 31st: Jan 31, Feb 28, Mar 31', () => {
    expect(nextOccurrenceDate(monthly, 31, '2026-01-31', '2026-01-31')).toBe('2026-02-28');
    expect(nextOccurrenceDate(monthly, 31, '2026-02-28', '2026-02-28')).toBe('2026-03-31');
    expect(nextOccurrenceDate(monthly, 31, '2026-03-31', '2026-03-31')).toBe('2026-04-30');
    expect(nextOccurrenceDate(monthly, 31, '2026-12-31', '2026-12-31')).toBe('2027-01-31');
  });

  it('in a leap year, the 31st and the 30th both fall on Feb 29', () => {
    expect(nextOccurrenceDate(monthly, 31, '2028-01-31', '2028-01-31')).toBe('2028-02-29');
    expect(nextOccurrenceDate(monthly, 30, '2028-01-30', '2028-01-30')).toBe('2028-02-29');
    expect(nextOccurrenceDate(monthly, 30, '2028-02-29', '2028-02-29')).toBe('2028-03-30');
  });

  it('without an anchor (base at closing), the day of the base applies', () => {
    expect(nextOccurrenceDate(monthly, null, '2026-11-17', '2026-11-17')).toBe('2026-12-17');
  });

  it('the anchor only exists in the monthly rule with from due: the due date, or today without a due date', () => {
    expect(anchorDayFor({ ...monthly, from: 'due' }, '2026-01-31', '2026-11-17')).toBe(31);
    expect(anchorDayFor({ ...monthly, from: 'due' }, null, '2026-11-17')).toBe(17);
    expect(anchorDayFor({ ...monthly, from: 'closed' }, '2026-01-31', '2026-11-17')).toBeNull();
    expect(anchorDayFor(daily, '2026-01-31', '2026-11-17')).toBeNull();
    expect(toStoredRecurrence({ ...monthly, from: 'due' }, '2026-01-31', '2026-11-17')).toEqual({ ...monthly, from: 'due', anchorDay: 31 });
    expect(toStoredRecurrence({ ...everyN(2), from: 'closed' }, '2026-01-31', '2026-11-17')).toEqual({ ...everyN(2), from: 'closed', anchorDay: null });
    expect(toStoredRecurrence(null, '2026-01-31', '2026-11-17')).toBeNull();
  });

  it('the public read drops the anchor; data outside the format throws', () => {
    expect(publicRecurrence({ ...monthly, from: 'due', anchorDay: 31 })).toEqual({ ...monthly, from: 'due' });
    expect(publicRecurrence(null)).toBeNull();
    expect(() => publicRecurrence({ ...monthly, from: 'due' })).toThrow();
  });

  it('the start is shifted by the same days as the due date, only with an old start and an old due date', () => {
    expect(shiftedStartDate('2026-01-29', '2026-01-31', '2026-02-28')).toBe('2026-02-26');
    expect(shiftedStartDate(null, '2026-01-31', '2026-02-28')).toBeNull();
    expect(shiftedStartDate('2026-01-29', null, '2026-02-28')).toBeNull();
  });
});

describe('[core:recurrence-today-in-timezone] today in the time zone of the owner', () => {
  it('near midnight the same instant falls on different days', () => {
    const instant = new Date('2026-11-18T02:30:00Z');
    expect(localDate(instant, 'America/Sao_Paulo')).toBe('2026-11-17');
    expect(localDate(instant, 'UTC')).toBe('2026-11-18');
    expect(localDate(new Date('2026-11-18T02:59:59Z'), 'America/Sao_Paulo')).toBe('2026-11-17');
    expect(localDate(new Date('2026-11-18T03:00:00Z'), 'America/Sao_Paulo')).toBe('2026-11-18');
  });

  it('at both daylight-saving transitions of America/New_York the wall clock applies', () => {
    expect(localDate(new Date('2026-03-09T03:30:00Z'), 'America/New_York')).toBe('2026-03-08');
    expect(localDate(new Date('2026-03-09T04:00:00Z'), 'America/New_York')).toBe('2026-03-09');
    expect(localDate(new Date('2026-11-02T04:30:00Z'), 'America/New_York')).toBe('2026-11-01');
    expect(localDate(new Date('2026-11-02T05:00:00Z'), 'America/New_York')).toBe('2026-11-02');
  });

  it('a time zone without daylight saving, and an unknown time zone', () => {
    expect(localDate(new Date('2026-07-01T14:59:00Z'), 'Asia/Tokyo')).toBe('2026-07-01');
    expect(localDate(new Date('2026-07-01T15:00:00Z'), 'Asia/Tokyo')).toBe('2026-07-02');
    expect(() => localDate(new Date(), 'Place/None')).toThrow(RangeError);
  });
});

describe('[core:recurrence-normalization] the request to store the rule', () => {
  it('checks the task id, sorts the days and removes repeats, and accepts null', () => {
    expect(normalizeSetTaskRecurrenceInput(TASK, { recurrence: { rule: { kind: 'weekly', weekdays: [5, 1, 5, 3] }, from: 'due' } })).toEqual({
      taskId: TASK,
      recurrence: { rule: { kind: 'weekly', weekdays: [1, 3, 5] }, from: 'due' },
    });
    expect(normalizeSetTaskRecurrenceInput(TASK, { recurrence: { rule: { kind: 'monthly' }, from: 'closed' } })).toEqual({
      taskId: TASK,
      recurrence: { rule: { kind: 'monthly' }, from: 'closed' },
    });
    expect(normalizeSetTaskRecurrenceInput(TASK, { recurrence: null })).toEqual({ taskId: TASK, recurrence: null });
  });

  it('refuses an id that is not a UUID in taskId and an invalid rule on the recurrence path', () => {
    const pathsOf = (taskId: unknown, value: unknown) => {
      try {
        normalizeSetTaskRecurrenceInput(taskId, value);
        return [];
      } catch (error) {
        if (!(error instanceof DomainFailure) || error.error.kind !== 'validation') throw error;
        return error.error.issues.map((issue) => issue.path);
      }
    };
    expect(pathsOf('TASK-1', { recurrence: null })).toEqual([['taskId']]);
    expect(pathsOf(TASK, { recurrence: { rule: { kind: 'weekly', weekdays: [] }, from: 'due' } })).toEqual([['recurrence', 'rule', 'weekdays']]);
    expect(pathsOf(TASK, { recurrence: { rule: { kind: 'every_n_days', interval: 0 }, from: 'due' } })).toEqual([['recurrence', 'rule', 'interval']]);
    expect(pathsOf(TASK, { recurrence: { rule: { kind: 'daily' }, from: 'never' } })).toEqual([['recurrence', 'from']]);
  });

  it('the hash is stable: the same rule in another order of days gives the same hash; another task gives another one', () => {
    const hash = (taskId: string, weekdays: number[]) =>
      requestHash(SET_TASK_RECURRENCE_OPERATION, normalizeSetTaskRecurrenceInput(taskId, { recurrence: { rule: { kind: 'weekly', weekdays }, from: 'due' } }));
    expect(hash(TASK, [3, 1, 1])).toBe(hash(TASK, [1, 3]));
    expect(hash(TASK, [1, 3])).not.toBe(hash(TASK, [1, 4]));
    expect(hash(TASK, [1, 3])).not.toBe(hash('018f4e9a-7c1b-7cc3-8d2e-6f1a2b3c4d5f', [1, 3]));
  });
});

describe('same rule and recurrence history', () => {
  it('sameRecurrence compares type, rule fields and base; null is only equal to null', () => {
    const a: Recurrence = { rule: { kind: 'weekly', weekdays: [1, 3] }, from: 'due' };
    expect(sameRecurrence(a, { rule: { kind: 'weekly', weekdays: [1, 3] }, from: 'due' })).toBe(true);
    expect(sameRecurrence(a, { rule: { kind: 'weekly', weekdays: [1, 4] }, from: 'due' })).toBe(false);
    expect(sameRecurrence(a, { ...a, from: 'closed' })).toBe(false);
    expect(sameRecurrence(a, null)).toBe(false);
    expect(sameRecurrence(null, a)).toBe(false);
    expect(sameRecurrence(null, null)).toBe(true);
  });

  it('set_recurrence and spawn_occurrence change no fields; the detail carries the rule or the occurrence', () => {
    const recurrence = { rule: { kind: 'daily' }, from: 'closed' };
    expect(activityChanges('set_recurrence', null, recurrence)).toEqual([]);
    expect(activityDetail('set_recurrence', null, recurrence)).toEqual({ kind: 'recurrence', recurrence });
    expect(activityDetail('set_recurrence', recurrence, null)).toEqual({ kind: 'recurrence', recurrence: null });
    expect(activityDetail('spawn_occurrence', null, { taskId: TASK, ref: 'TASK-9', dueDate: '2026-11-20' })).toEqual({
      kind: 'occurrence',
      ref: 'TASK-9',
      dueDate: '2026-11-20',
    });
    expect(() => activityDetail('spawn_occurrence', null, { ref: 'TASK-9' })).toThrow();
  });
});
