import { localDate } from '../../../shared/domain/index.ts';

export function todayInTimezone(now: Date, timeZone: string): string {
  return localDate(now, timeZone);
}
