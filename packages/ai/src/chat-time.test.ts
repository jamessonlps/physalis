import { describe, expect, it } from 'vitest';
import { formatCurrentTime, longDate, weekdayName } from './chat-time.ts';

describe('[ai:chat-current-time] the date and the current time in the zone of the profile', () => {
  it('[ai:chat-current-time] says the weekday, the date, the time, the instant with the offset and the zone of the profile', () => {
    expect(formatCurrentTime(new Date('2026-11-21T23:15:00Z'), 'America/Sao_Paulo')).toBe(
      'Now: Saturday, Nov 21, 2026, 20:15 (2026-11-21T20:15-03:00). Time zone: America/Sao_Paulo (UTC-03:00), the one of the profile.',
    );
    expect(formatCurrentTime(new Date('2026-11-27T15:05:59.900Z'), 'America/Sao_Paulo')).toContain('Now: Friday, Nov 27, 2026, 12:05 (2026-11-27T12:05-03:00)');
    expect(weekdayName('2026-11-22')).toBe('Sunday');
    expect(weekdayName('2026-11-23')).toBe('Monday');
    expect(weekdayName('2026-11-24')).toBe('Tuesday');
    expect(weekdayName('2026-11-25')).toBe('Wednesday');
    expect(weekdayName('2026-11-26')).toBe('Thursday');
    expect(longDate('2026-11-27')).toBe('Friday, Nov 27, 2026');
  });

  it('[ai:chat-current-time] a zone with daylight saving time changes the offset: America/New_York in January and in July', () => {
    expect(formatCurrentTime(new Date('2026-01-15T17:00:00Z'), 'America/New_York')).toBe(
      'Now: Thursday, Jan 15, 2026, 12:00 (2026-01-15T12:00-05:00). Time zone: America/New_York (UTC-05:00), the one of the profile.',
    );
    expect(formatCurrentTime(new Date('2026-07-15T17:00:00Z'), 'America/New_York')).toBe(
      'Now: Wednesday, Jul 15, 2026, 13:00 (2026-07-15T13:00-04:00). Time zone: America/New_York (UTC-04:00), the one of the profile.',
    );
  });

  it('[ai:chat-current-time] near midnight the day is the one of the zone, not the UTC one: 23:30 in America/Sao_Paulo is 02:30 UTC of the next day', () => {
    const text = formatCurrentTime(new Date('2026-11-22T02:30:00Z'), 'America/Sao_Paulo');
    expect(text).toContain('Now: Saturday, Nov 21, 2026, 23:30 (2026-11-21T23:30-03:00)');
    expect(formatCurrentTime(new Date('2026-11-22T03:00:00Z'), 'America/Sao_Paulo')).toContain('Sunday, Nov 22, 2026, 00:00 (2026-11-22T00:00-03:00)');
    expect(formatCurrentTime(new Date('2026-11-21T23:30:00Z'), 'Asia/Tokyo')).toContain('Sunday, Nov 22, 2026, 08:30 (2026-11-22T08:30+09:00). Time zone: Asia/Tokyo (UTC+09:00)');
  });

  it('[ai:chat-current-time] a zone with a half-hour offset and UTC, with the offset +00:00; an unknown zone throws', () => {
    expect(formatCurrentTime(new Date('2026-11-21T12:00:00Z'), 'Asia/Kolkata')).toContain('17:30 (2026-11-21T17:30+05:30). Time zone: Asia/Kolkata (UTC+05:30)');
    expect(formatCurrentTime(new Date('2026-11-21T12:00:00Z'), 'UTC')).toBe('Now: Saturday, Nov 21, 2026, 12:00 (2026-11-21T12:00+00:00). Time zone: UTC (UTC+00:00), the one of the profile.');
    expect(() => formatCurrentTime(new Date('2026-11-21T12:00:00Z'), 'Marte/Olympus')).toThrow(RangeError);
  });
});
