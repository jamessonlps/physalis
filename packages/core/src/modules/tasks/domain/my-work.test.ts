import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { parseMyWorkRange } from './my-work.ts';

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused the request');
}

describe('"My work": the week range', () => {
  it('[core:my-work-week-range] accepts a Sunday as the week start and ends the week on the Saturday, six days later', () => {
    expect(parseMyWorkRange('2026-11-11', '2026-11-08')).toMatchObject({ weekStart: '2026-11-08', weekEnd: '2026-11-14' });
  });

  it('[core:my-work-week-range] refuses every other day of the week as the start, on the weekStart field', () => {
    for (const day of ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14']) {
      expect(failureOf(() => parseMyWorkRange('2026-11-11', day)), day).toEqual({
        kind: 'validation',
        issues: [{ path: ['weekStart'], code: 'not_sunday' }],
      });
    }
  });

  it('[core:my-work-week-range] refuses a week start that is not a date, on the weekStart field, and a today that is not a date, on today', () => {
    for (const wrong of ['Sunday', '08/11/2026', '2026-02-30', '', undefined]) {
      expect(failureOf(() => parseMyWorkRange('2026-11-11', wrong)), String(wrong)).toMatchObject({
        kind: 'validation',
        issues: [{ path: ['weekStart'] }],
      });
    }
    expect(failureOf(() => parseMyWorkRange('today', '2026-11-08'))).toMatchObject({
      kind: 'validation',
      issues: [{ path: ['today'] }],
    });
  });

  it('[core:my-work-week-range] the week crosses the end of a month and of a year, and a leap day', () => {
    expect(parseMyWorkRange('2026-11-25', '2026-11-22')).toMatchObject({ weekEnd: '2026-11-28' });
    expect(parseMyWorkRange('2026-11-30', '2026-11-29')).toMatchObject({ weekEnd: '2026-12-05' });
    expect(parseMyWorkRange('2026-12-30', '2026-12-27')).toMatchObject({ weekEnd: '2027-01-02' });
    expect(parseMyWorkRange('2028-02-27', '2028-02-27')).toMatchObject({ weekEnd: '2028-03-04' });
  });

  it('[core:my-work-week-range] the overdue tasks end at the earlier of the week start and today', () => {
    expect(parseMyWorkRange('2026-11-11', '2026-11-08').overdueBefore).toBe('2026-11-08');
    expect(parseMyWorkRange('2026-11-11', '2026-11-22').overdueBefore).toBe('2026-11-11');
    expect(parseMyWorkRange('2026-11-11', '2026-11-01').overdueBefore).toBe('2026-11-01');
    expect(parseMyWorkRange('2026-11-08', '2026-11-08').overdueBefore).toBe('2026-11-08');
  });
});
