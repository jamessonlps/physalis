import { localDateIn } from '@physalis/contracts';

const DAY_MS = 24 * 60 * 60 * 1000;

const wallFormatters = new Map<string, Intl.DateTimeFormat>();

function wallFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = wallFormatters.get(timeZone);
  if (cached !== undefined) return cached;
  const created = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  wallFormatters.set(timeZone, created);
  return created;
}

function wallClockMs(instantMs: number, timeZone: string): number {
  const parts = new Map(wallFormatter(timeZone).formatToParts(new Date(instantMs)).map((part) => [part.type, Number(part.value)]));
  const value = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.get(type));
  return Date.UTC(value('year'), value('month') - 1, value('day'), value('hour'), value('minute'), value('second'));
}

function offsetAt(instantMs: number, timeZone: string): number {
  return wallClockMs(instantMs, timeZone) - instantMs;
}

function parseDate(date: string): { year: number; month: number; day: number } {
  return { year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)), day: Number(date.slice(8, 10)) };
}

export function zonedInstant(date: string, time: string, timeZone: string): Date {
  const { year, month, day } = parseDate(date);
  const wall = Date.UTC(year, month - 1, day, Number(time.slice(0, 2)), Number(time.slice(3, 5)));
  const before = offsetAt(wall - DAY_MS, timeZone);
  const after = offsetAt(wall + DAY_MS, timeZone);
  const matches = [wall - before, wall - after].filter((candidate) => wallClockMs(candidate, timeZone) === wall);
  if (matches.length > 0) return new Date(Math.min(...matches));
  return new Date(wall - before);
}

export function localDate(now: Date, timeZone: string): string {
  return localDateIn(now, timeZone);
}

export function calendarDaysBefore(date: string, daysBefore: number): string {
  const { year, month, day } = parseDate(date);
  return new Date(Date.UTC(year, month - 1, day - daysBefore)).toISOString().slice(0, 10);
}
