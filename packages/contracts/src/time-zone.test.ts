import { describe, expect, it } from 'vitest';
import { FirstAccessInput, IanaTimeZone, isIanaTimeZone, localDateIn, UpdateProfileInput } from './index.ts';

describe('[contracts:iana-timezone] the profile time zone and today in the zone', () => {
  it('[contracts:iana-timezone] accepts IANA names that Intl knows', () => {
    for (const zone of ['America/Sao_Paulo', 'Europe/Lisbon', 'UTC', 'America/Argentina/Buenos_Aires', 'Etc/GMT+3']) {
      expect(IanaTimeZone.safeParse(zone).success, zone).toBe(true);
    }
  });

  it('[contracts:iana-timezone] refuses empty, junk, a fixed offset and a name that does not exist', () => {
    for (const zone of ['', ' ', 'real garbage', '+03:00', '-0300', 'UTC+3', 'America/Not_Exist', '../etc/passwd', 'a'.repeat(101)]) {
      expect(IanaTimeZone.safeParse(zone).success, zone).toBe(false);
      expect(isIanaTimeZone(zone), zone).toBe(false);
    }
    expect(IanaTimeZone.safeParse(3).success).toBe(false);
  });

  it('[contracts:iana-timezone] the zone goes into the profile and into first access, and the invalid one points at timezone', () => {
    const wrong = UpdateProfileInput.safeParse({ timezone: '+03:00' });
    expect(wrong.success).toBe(false);
    expect(wrong.error?.issues.map((issue) => issue.path)).toEqual([['timezone']]);
    expect(UpdateProfileInput.parse({ timezone: 'Europe/Lisbon' })).toEqual({ timezone: 'Europe/Lisbon' });
    const first = FirstAccessInput.safeParse({ name: 'Ana', email: 'ana@example.test', password: 'x'.repeat(12), workspaceName: 'Home', timezone: 'garbage' });
    expect(first.error?.issues.map((issue) => issue.path)).toEqual([['timezone']]);
  });

  it('[contracts:iana-timezone] the same instant falls on different days in two zones', () => {
    const instant = new Date('2026-11-12T01:00:00.000Z');

    expect(localDateIn(instant, 'America/Sao_Paulo')).toBe('2026-11-11');
    expect(localDateIn(instant, 'UTC')).toBe('2026-11-12');
    expect(localDateIn(instant, 'Asia/Tokyo')).toBe('2026-11-12');
    expect(localDateIn(new Date('2026-11-12T15:30:00.000Z'), 'Asia/Tokyo')).toBe('2026-11-13');
  });

  it('[contracts:iana-timezone] crosses the Lisbon daylight saving time change in both directions', () => {
    expect(localDateIn(new Date('2026-03-28T23:30:00.000Z'), 'Europe/Lisbon')).toBe('2026-03-28');
    expect(localDateIn(new Date('2026-03-29T23:30:00.000Z'), 'Europe/Lisbon')).toBe('2026-03-30');
    expect(localDateIn(new Date('2026-10-24T23:30:00.000Z'), 'Europe/Lisbon')).toBe('2026-10-25');
    expect(localDateIn(new Date('2026-10-25T23:30:00.000Z'), 'Europe/Lisbon')).toBe('2026-10-25');
  });

  it('[contracts:iana-timezone] an unknown zone throws like Intl', () => {
    expect(() => localDateIn(new Date(), 'America/Not_Exist')).toThrow(RangeError);
  });
});
