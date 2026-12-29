import { IsoDate, validation } from '@physalis/contracts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';

export function parseToday(value: unknown): string {
  return parseOrFail(IsoDate, value, ['today']);
}

const DAY_MS = 86_400_000;
const SUNDAY = 0;
const WEEK_LAST_DAY_OFFSET = 6;

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

export type MyWorkRange = {
  readonly today: string;
  readonly weekStart: string;
  readonly weekEnd: string;
  readonly overdueBefore: string;
};

export function parseMyWorkRange(today: unknown, weekStart: unknown): MyWorkRange {
  const day = parseToday(today);
  const start = parseOrFail(IsoDate, weekStart, ['weekStart']);
  if (new Date(Date.parse(`${start}T00:00:00Z`)).getUTCDay() !== SUNDAY) {
    throw new DomainFailure(validation([{ path: ['weekStart'], code: 'not_sunday' }]));
  }
  return {
    today: day,
    weekStart: start,
    weekEnd: addDays(start, WEEK_LAST_DAY_OFFSET),
    overdueBefore: start < day ? start : day,
  };
}
