import { describe, expect, it } from 'vitest';
import { todayInTimezone } from './session-view.ts';

describe('[core:today-in-timezone] the date today in the time zone of the person', () => {
  it('[core:today-in-timezone] a zone west of UTC is still on the day before, and a zone east of UTC is already on the next one', () => {
    const instant = new Date('2026-11-23T03:00:00.000Z');
    expect(todayInTimezone(instant, 'UTC')).toBe('2026-11-23');
    expect(todayInTimezone(instant, 'America/Los_Angeles')).toBe('2026-11-22');
    expect(todayInTimezone(new Date('2026-11-22T20:00:00.000Z'), 'Asia/Tokyo')).toBe('2026-11-23');
    expect(todayInTimezone(new Date('2026-11-22T20:00:00.000Z'), 'UTC')).toBe('2026-11-22');
  });

  it('[core:today-in-timezone] the day turns at local midnight, to the second', () => {
    expect(todayInTimezone(new Date('2026-11-23T02:59:59.000Z'), 'America/Sao_Paulo')).toBe('2026-11-22');
    expect(todayInTimezone(new Date('2026-11-23T03:00:00.000Z'), 'America/Sao_Paulo')).toBe('2026-11-23');
    expect(todayInTimezone(new Date('2026-11-22T18:29:59.000Z'), 'Asia/Kolkata')).toBe('2026-11-22');
    expect(todayInTimezone(new Date('2026-11-22T18:30:00.000Z'), 'Asia/Kolkata')).toBe('2026-11-23');
  });

  it('[core:today-in-timezone] the offset in force at that instant counts: daylight saving time ending and starting in New York', () => {
    expect(todayInTimezone(new Date('2026-11-02T04:30:00.000Z'), 'America/New_York')).toBe('2026-11-01');
    expect(todayInTimezone(new Date('2026-11-02T05:00:00.000Z'), 'America/New_York')).toBe('2026-11-02');
    expect(todayInTimezone(new Date('2026-11-01T03:59:00.000Z'), 'America/New_York')).toBe('2026-10-31');
    expect(todayInTimezone(new Date('2026-11-01T04:00:00.000Z'), 'America/New_York')).toBe('2026-11-01');
    expect(todayInTimezone(new Date('2026-03-09T04:30:00.000Z'), 'America/New_York')).toBe('2026-03-09');
    expect(todayInTimezone(new Date('2026-03-09T03:59:00.000Z'), 'America/New_York')).toBe('2026-03-08');
  });

  it('[core:today-in-timezone] a zone that does not exist is refused, never read as UTC', () => {
    expect(() => todayInTimezone(new Date('2026-11-23T12:00:00.000Z'), 'Mars/Olympus')).toThrow(RangeError);
  });
});
