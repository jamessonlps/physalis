import { z } from 'zod';
import { neutralize } from './chat-prompt.ts';
import { longDate } from './chat-time.ts';

export const CALC_ITEMS_MAX = 10;
export const CALC_STEPS_MAX = 6;
export const CALC_AMOUNT_MAX = 1000;
export const CALC_LABEL_MAX = 60;
export const CALC_MIN_YEAR = 1900;
export const CALC_MAX_YEAR = 2200;

export const WEEKDAY_NAMES = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;

const AddStep = z.strictObject({
  op: z.literal('add'),
  unit: z.enum(['day', 'business_day', 'week', 'month', 'year']),
  amount: z.int().min(-CALC_AMOUNT_MAX).max(CALC_AMOUNT_MAX),
});
const StartOfStep = z.strictObject({ op: z.literal('start_of'), unit: z.enum(['week', 'month', 'year']) });
const EndOfStep = z.strictObject({ op: z.literal('end_of'), unit: z.enum(['week', 'month', 'year']) });
const WeekdayStep = z.strictObject({
  op: z.literal('weekday'),
  day: z.enum(WEEKDAY_NAMES),
  direction: z.enum(['next', 'previous']),
  includeFrom: z.boolean().default(false),
});

export const DateStep = z.discriminatedUnion('op', [AddStep, StartOfStep, EndOfStep, WeekdayStep]);
export type DateStep = z.output<typeof DateStep>;

export const CalculateDatesArgs = z.strictObject({
  items: z
    .array(
      z.strictObject({
        label: z.string().trim().min(1).max(CALC_LABEL_MAX).describe('The name of the deadline, such as "delivery" or "meeting".'),
        from: z.string().max(40).optional().describe('The start date, YYYY-MM-DD. Without it, today in the time zone of the person is used.'),
        steps: z.array(DateStep).max(CALC_STEPS_MAX),
      }),
    )
    .min(1)
    .max(CALC_ITEMS_MAX),
});
export type CalculateDatesArgs = z.output<typeof CalculateDatesArgs>;

export class DateCalcError extends Error {
  override readonly name = 'DateCalcError';
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

function parseIso(text: string): Date | null {
  const match = ISO_DATE.exec(text);
  if (match === null) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < CALC_MIN_YEAR || year > CALC_MAX_YEAR) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date : null;
}

export function isoOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

const addDays = (date: Date, days: number): Date => new Date(date.getTime() + days * DAY_MS);
const daysInMonth = (year: number, month: number): number => new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
const mondayIndex = (date: Date): number => (date.getUTCDay() + 6) % 7;

function addMonths(date: Date, months: number): Date {
  const total = date.getUTCFullYear() * 12 + date.getUTCMonth() + months;
  const year = Math.floor(total / 12);
  const month = total - year * 12;
  return new Date(Date.UTC(year, month, Math.min(date.getUTCDate(), daysInMonth(year, month))));
}

function addBusinessDays(date: Date, amount: number): Date {
  const direction = Math.sign(amount);
  let current = date;
  let left = Math.abs(amount);
  while (left > 0) {
    current = addDays(current, direction);
    if (current.getUTCDay() !== 0 && current.getUTCDay() !== 6) left -= 1;
  }
  return current;
}

function applyAdd(date: Date, step: z.output<typeof AddStep>): Date {
  switch (step.unit) {
    case 'day':
      return addDays(date, step.amount);
    case 'week':
      return addDays(date, step.amount * 7);
    case 'business_day':
      return addBusinessDays(date, step.amount);
    case 'month':
      return addMonths(date, step.amount);
    case 'year':
      return addMonths(date, step.amount * 12);
  }
}

function applyStartOf(date: Date, unit: 'week' | 'month' | 'year'): Date {
  switch (unit) {
    case 'week':
      return addDays(date, -mondayIndex(date));
    case 'month':
      return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
    case 'year':
      return new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  }
}

function applyEndOf(date: Date, unit: 'week' | 'month' | 'year'): Date {
  switch (unit) {
    case 'week':
      return addDays(date, 6 - mondayIndex(date));
    case 'month':
      return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0));
    case 'year':
      return new Date(Date.UTC(date.getUTCFullYear(), 11, 31));
  }
}

function applyWeekday(date: Date, step: z.output<typeof WeekdayStep>): Date {
  const target = WEEKDAY_NAMES.indexOf(step.day);
  const forward = (target - mondayIndex(date) + 7) % 7;
  const distance = step.direction === 'next' ? forward : (7 - forward) % 7;
  const taken = distance === 0 && !step.includeFrom ? 7 : distance;
  return addDays(date, step.direction === 'next' ? taken : -taken);
}

function applyStep(date: Date, step: DateStep): Date {
  switch (step.op) {
    case 'add':
      return applyAdd(date, step);
    case 'start_of':
      return applyStartOf(date, step.unit);
    case 'end_of':
      return applyEndOf(date, step.unit);
    case 'weekday':
      return applyWeekday(date, step);
  }
}

const inRange = (date: Date): boolean => date.getUTCFullYear() >= CALC_MIN_YEAR && date.getUTCFullYear() <= CALC_MAX_YEAR;

function resultOf(item: CalculateDatesArgs['items'][number], today: string): string {
  const start = item.from ?? today;
  const origin = parseIso(start);
  if (origin === null) throw new DateCalcError(`Item "${item.label}": the date "${start}" is not a valid date between ${String(CALC_MIN_YEAR)} and ${String(CALC_MAX_YEAR)}. Use YYYY-MM-DD, such as 2026-11-27.`);
  let current = origin;
  for (const step of item.steps) {
    current = applyStep(current, step);
    if (!inRange(current)) throw new DateCalcError(`Item "${item.label}": the result falls outside the years ${String(CALC_MIN_YEAR)} to ${String(CALC_MAX_YEAR)}.`);
  }
  return isoOf(current);
}

export function calculateDates(args: CalculateDatesArgs, today: string): string {
  const lines = args.items.map((item) => {
    const iso = resultOf(item, today);
    return `${neutralize(item.label)}: ${longDate(iso)} (${iso})`;
  });
  return [`Today: ${longDate(today)} (${today})`, ...lines].join('\n');
}
