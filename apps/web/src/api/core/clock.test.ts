import { localDateIn } from '@physalis/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { browserTimeZone, clockOf, clockTimeZone, onClockTimeZoneChange, resetClockTimeZone, setClockTimeZone } from './clock';

const INSTANT = new Date('2026-11-12T01:30:00.000Z');

afterEach(() => {
  resetClockTimeZone();
});

describe('[web-api:today-in-profile-timezone] today from the clock', () => {
  it('[web-api:today-in-profile-timezone] before /me, the browser’s timezone applies', () => {
    expect(clockTimeZone()).toBe(browserTimeZone());
    expect(clockOf(INSTANT)).toEqual({ today: localDateIn(INSTANT, browserTimeZone()), now: '2026-11-12T01:30:00.000Z' });
  });

  it('[web-api:today-in-profile-timezone] today comes from the profile’s timezone and changes when the timezone changes', () => {
    setClockTimeZone('America/Sao_Paulo');
    expect(clockOf(INSTANT).today).toBe('2026-11-11');

    setClockTimeZone('Asia/Tokyo');
    expect(clockTimeZone()).toBe('Asia/Tokyo');
    expect(clockOf(INSTANT).today).toBe('2026-11-12');
  });

  it('[web-api:today-in-profile-timezone] changing the timezone notifies subscribers; the same timezone and an invalid timezone do not notify', () => {
    const listener = vi.fn();
    const stop = onClockTimeZoneChange(listener);

    setClockTimeZone('Europe/Lisbon');
    setClockTimeZone('Europe/Lisbon');
    setClockTimeZone('+03:00');
    setClockTimeZone('');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(clockTimeZone()).toBe('Europe/Lisbon');

    resetClockTimeZone();
    resetClockTimeZone();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(clockTimeZone()).toBe(browserTimeZone());

    stop();
    setClockTimeZone('Asia/Tokyo');
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
