import { describe, expect, it } from 'vitest';

import { weekEndOf, weekStartFromParam, weekStartOf } from './my-work-week';

describe('[web:my-work-week] the week shown in "My work"', () => {
  it('[web:my-work-week] the week of today starts on the Sunday before it, and on today when today is a Sunday', () => {
    expect(weekStartOf('2026-11-11')).toBe('2026-11-08');
    expect(weekStartOf('2026-11-08')).toBe('2026-11-08');
    expect(weekStartOf('2026-11-14')).toBe('2026-11-08');
    expect(weekStartOf('2026-12-02')).toBe('2026-11-29');
    expect(weekStartOf('2027-01-01')).toBe('2026-12-27');
  });

  it('[web:my-work-week] without the parameter, the week is the one of today', () => {
    expect(weekStartFromParam(undefined, '2026-11-11')).toBe('2026-11-08');
    expect(weekStartFromParam(undefined, '2026-11-08')).toBe('2026-11-08');
  });

  it('[web:my-work-week] a Sunday in the parameter is the week as it is, even a far one', () => {
    expect(weekStartFromParam('2026-11-22', '2026-11-11')).toBe('2026-11-22');
    expect(weekStartFromParam('2025-01-05', '2026-11-11')).toBe('2025-01-05');
  });

  it('[web:my-work-week] a parameter that is not a Sunday becomes the Sunday of its week', () => {
    expect(weekStartFromParam('2026-11-25', '2026-11-11')).toBe('2026-11-22');
    expect(weekStartFromParam('2026-11-28', '2026-11-11')).toBe('2026-11-22');
    expect(weekStartFromParam('2026-11-29', '2026-11-11')).toBe('2026-11-29');
  });

  it('[web:my-work-week] a parameter that is not a valid date becomes the week of today', () => {
    for (const wrong of ['', 'this-week', '22/11/2026', '2026-02-30', '2026-13-01', '0000-01-01', '2026-11-22T10:00']) {
      expect(weekStartFromParam(wrong, '2026-11-11'), wrong).toBe('2026-11-08');
    }
  });

  it('[web:my-work-week] the week ends on the Saturday, six days after the Sunday, across month, year and a leap day', () => {
    expect(weekEndOf('2026-11-08')).toBe('2026-11-14');
    expect(weekEndOf('2026-11-29')).toBe('2026-12-05');
    expect(weekEndOf('2026-12-27')).toBe('2027-01-02');
    expect(weekEndOf('2028-02-27')).toBe('2028-03-04');
  });
});
