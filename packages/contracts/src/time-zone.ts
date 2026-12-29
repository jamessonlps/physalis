import './zod-runtime.ts';
import { z } from 'zod';

const IANA_NAME = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;

export function isIanaTimeZone(value: string): boolean {
  if (!IANA_NAME.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const IanaTimeZone = z.string().max(100).refine(isIanaTimeZone);
export type IanaTimeZone = z.infer<typeof IanaTimeZone>;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterOf(timeZone: string): Intl.DateTimeFormat {
  const cached = formatters.get(timeZone);
  if (cached !== undefined) return cached;
  const created = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  formatters.set(timeZone, created);
  return created;
}

export function localDateIn(now: Date, timeZone: string): string {
  const parts = formatterOf(timeZone).formatToParts(now);
  const part = (type: 'year' | 'month' | 'day') =>
    parts
      .filter((item) => item.type === type)
      .map((item) => item.value)
      .join('');
  return `${part('year')}-${part('month')}-${part('day')}`;
}
