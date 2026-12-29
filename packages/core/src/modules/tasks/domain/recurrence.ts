import {
  SetTaskRecurrenceInput,
  StoredRecurrence,
  TaskId,
  type Recurrence,
  type RecurrenceRule,
} from '@physalis/contracts';
import { parseOrFail } from '../../../shared/domain/index.ts';

export const SET_TASK_RECURRENCE_OPERATION = 'set_task_recurrence';
export const SET_RECURRENCE_OPERATION = 'set_recurrence';
export const SPAWN_OCCURRENCE_OPERATION = 'spawn_occurrence';

export type NormalizedSetTaskRecurrence = {
  readonly taskId: TaskId;
  readonly recurrence: Recurrence | null;
};

function normalizeRule(rule: RecurrenceRule): RecurrenceRule {
  if (rule.kind !== 'weekly') return rule;
  return { kind: 'weekly', weekdays: [...new Set(rule.weekdays)].sort((a, b) => a - b) };
}

export function normalizeSetTaskRecurrenceInput(taskId: unknown, value: unknown): NormalizedSetTaskRecurrence {
  const id = parseOrFail(TaskId, taskId, ['taskId']);
  const parsed = parseOrFail(SetTaskRecurrenceInput, value);
  if (parsed.recurrence === null) return { taskId: id, recurrence: null };
  return { taskId: id, recurrence: { rule: normalizeRule(parsed.recurrence.rule), from: parsed.recurrence.from } };
}

const DAY_MS = 24 * 60 * 60 * 1000;

function dayNumber(date: string): number {
  return Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / DAY_MS;
}

function fromDayNumber(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

function dayOfMonth(date: string): number {
  return Number(date.slice(8, 10));
}

function anchoredIn(year: number, monthIndex: number, anchor: number): string {
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, monthIndex, Math.min(anchor, lastDay))).toISOString().slice(0, 10);
}

export function anchorDayFor(recurrence: Recurrence, dueDate: string | null, today: string): number | null {
  if (recurrence.rule.kind !== 'monthly' || recurrence.from !== 'due') return null;
  return dayOfMonth(dueDate ?? today);
}

export function toStoredRecurrence(recurrence: Recurrence | null, dueDate: string | null, today: string): StoredRecurrence | null {
  if (recurrence === null) return null;
  return { rule: recurrence.rule, from: recurrence.from, anchorDay: anchorDayFor(recurrence, dueDate, today) };
}

export function publicRecurrence(stored: unknown): Recurrence | null {
  if (stored === null) return null;
  const parsed = StoredRecurrence.parse(stored);
  return { rule: parsed.rule, from: parsed.from };
}

export function occurrenceBase(recurrence: Pick<Recurrence, 'from'>, dueDate: string | null, today: string): string {
  return recurrence.from === 'due' ? (dueDate ?? today) : today;
}

function firstWeekdayFrom(date: string, weekdays: readonly number[]): string {
  const start = dayNumber(date);
  const weekday = (start + 4) % 7;
  const offsets = weekdays.map((day) => (day - weekday + 7) % 7);
  return fromDayNumber(start + Math.min(...offsets));
}

function firstAfter(rule: RecurrenceRule, anchor: number, base: string): string {
  switch (rule.kind) {
    case 'daily':
      return fromDayNumber(dayNumber(base) + 1);
    case 'every_n_days':
      return fromDayNumber(dayNumber(base) + rule.interval);
    case 'weekly':
      return firstWeekdayFrom(fromDayNumber(dayNumber(base) + 1), rule.weekdays);
    case 'monthly':
      return anchoredIn(Number(base.slice(0, 4)), Number(base.slice(5, 7)), anchor);
  }
}

function firstFromToday(rule: RecurrenceRule, anchor: number, base: string, today: string): string {
  switch (rule.kind) {
    case 'daily':
      return today;
    case 'every_n_days': {
      const steps = Math.ceil((dayNumber(today) - dayNumber(base)) / rule.interval);
      return fromDayNumber(dayNumber(base) + steps * rule.interval);
    }
    case 'weekly':
      return firstWeekdayFrom(today, rule.weekdays);
    case 'monthly': {
      const year = Number(today.slice(0, 4));
      const monthIndex = Number(today.slice(5, 7)) - 1;
      const thisMonth = anchoredIn(year, monthIndex, anchor);
      return thisMonth >= today ? thisMonth : anchoredIn(year, monthIndex + 1, anchor);
    }
  }
}

export function nextOccurrenceDate(recurrence: Pick<Recurrence, 'rule'>, anchorDay: number | null, base: string, today: string): string {
  const anchor = anchorDay ?? dayOfMonth(base);
  const next = firstAfter(recurrence.rule, anchor, base);
  return next >= today ? next : firstFromToday(recurrence.rule, anchor, base, today);
}

export function shiftedStartDate(startDate: string | null, oldDueDate: string | null, newDueDate: string): string | null {
  if (startDate === null || oldDueDate === null) return null;
  return fromDayNumber(dayNumber(startDate) + dayNumber(newDueDate) - dayNumber(oldDueDate));
}

export function sameRecurrence(a: Recurrence | null, b: Recurrence | null): boolean {
  if (a === null || b === null) return a === b;
  return a.from === b.from && JSON.stringify(Object.entries(a.rule).sort()) === JSON.stringify(Object.entries(b.rule).sort());
}
