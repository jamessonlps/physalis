import { IsoDate } from '@physalis/contracts';

const DAY_MS = 86_400_000;

function dayOfWeek(date: string): number {
  return new Date(Date.parse(`${date}T00:00:00Z`)).getUTCDay();
}

export function weekStartOf(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - dayOfWeek(date) * DAY_MS).toISOString().slice(0, 10);
}

export function weekStartFromParam(param: string | undefined, today: string): string {
  const parsed = IsoDate.safeParse(param);
  return weekStartOf(parsed.success ? parsed.data : today);
}

export function weekEndOf(weekStart: string): string {
  return new Date(Date.parse(`${weekStart}T00:00:00Z`) + 6 * DAY_MS).toISOString().slice(0, 10);
}
