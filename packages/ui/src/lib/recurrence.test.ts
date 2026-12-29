import { describe, expect, it } from 'vitest';

import { describeRecurrence, nextDueDate, nextOccurrences } from './recurrence';

describe('nextOccurrences', () => {
  it('counts day by day and every N days', () => {
    expect(nextOccurrences({ kind: 'daily' }, '2026-10-30', 3)).toEqual(['2026-10-31', '2026-11-01', '2026-11-02']);
    expect(nextOccurrences({ kind: 'every-n-days', interval: 3 }, '2026-10-27', 2)).toEqual(['2026-10-30', '2026-11-02']);
  });

  it('finds the chosen weekdays', () => {
    expect(nextOccurrences({ kind: 'weekly', weekdays: [1, 3] }, '2026-10-27', 3)).toEqual([
      '2026-10-28',
      '2026-11-02',
      '2026-11-04',
    ]);
    expect(nextOccurrences({ kind: 'weekly', weekdays: [] }, '2026-10-27', 3)).toEqual([]);
  });

  it('keeps the day of the month and falls on the last day in short months', () => {
    expect(nextOccurrences({ kind: 'monthly' }, '2026-01-31', 3)).toEqual(['2026-02-28', '2026-03-31', '2026-04-30']);
    expect(nextOccurrences({ kind: 'monthly' }, '2026-12-15', 2)).toEqual(['2027-01-15', '2027-02-15']);
  });
});

describe('nextDueDate', () => {
  it('counts from the due date or from when the task was closed', () => {
    const rule = { kind: 'every-n-days', interval: 7 } as const;
    expect(nextDueDate({ rule, from: 'due' }, '2026-10-20', '2026-10-27')).toBe('2026-10-27');
    expect(nextDueDate({ rule, from: 'closed' }, '2026-10-20', '2026-10-27')).toBe('2026-11-03');
    expect(nextDueDate({ rule, from: 'due' }, null, '2026-10-27')).toBe('2026-11-03');
  });
});

describe('describeRecurrence', () => {
  it('describes the rule', () => {
    expect(describeRecurrence({ rule: { kind: 'weekly', weekdays: [3, 1] }, from: 'due' })).toBe('Every week: Mon, Wed');
    expect(describeRecurrence({ rule: { kind: 'every-n-days', interval: 10 }, from: 'due' })).toBe('Every 10 days');
    expect(describeRecurrence({ rule: { kind: 'monthly' }, from: 'closed' })).toBe('Every month');
  });
});
