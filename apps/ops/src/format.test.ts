import { describe, expect, it } from 'vitest';
import { formatBytes, formatDateTime } from './format.ts';

describe('English formats', () => {
  it('[ops:english-output] date and time: year first (ISO), 24 hours, in the requested time zone (Brasília by default)', () => {
    expect(formatDateTime(new Date('2026-11-11T17:30:00.000Z'))).toBe('2026-11-11 14:30');
    expect(formatDateTime(new Date('2026-11-11T02:05:00.000Z'))).toBe('2026-11-10 23:05');
    expect(formatDateTime(new Date('2026-11-11T00:00:00.000Z'), 'UTC')).toBe('2026-11-11 00:00');
  });

  it('[ops:english-output] a day that is also a valid month is not read the other way round', () => {
    expect(formatDateTime(new Date('2026-01-02T12:00:00.000Z'), 'UTC')).toBe('2026-01-02 12:00');
  });

  it.each([
    [0, '0 bytes'],
    [1023, '1,023 bytes'],
    [1024, '1 KB'],
    [1536, '1.5 KB'],
    [12_899_328, '12.3 MB'],
    [5 * 1024 ** 3, '5 GB'],
    [3 * 1024 ** 4, '3 TB'],
    [5000 * 1024 ** 4, '5,000 TB'],
  ])('[ops:english-output] size of %i bytes is "%s"', (bytes, text) => {
    expect(formatBytes(bytes)).toBe(text);
  });
});
