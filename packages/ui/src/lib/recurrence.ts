import { m } from '@physalis/i18n';
import { WEEKDAY_SHORT, WEEKDAYS, type Recurrence, type RecurrenceRule } from '#lib/domain';
import { addDays, parseIsoDate, toIsoDate } from './format';

function daysInMonth(year: number, monthIndex: number): number {
  return new Date(year, monthIndex + 1, 0).getDate();
}

function addMonths(iso: string, months: number, dayOfMonth: number): string {
  const base = parseIsoDate(iso);
  const target = new Date(base.getFullYear(), base.getMonth() + months, 1);
  const day = Math.min(dayOfMonth, daysInMonth(target.getFullYear(), target.getMonth()));
  return toIsoDate(new Date(target.getFullYear(), target.getMonth(), day));
}

export function nextOccurrences(rule: RecurrenceRule, afterIso: string, count: number): string[] {
  const result: string[] = [];
  switch (rule.kind) {
    case 'daily':
      for (let index = 1; index <= count; index += 1) result.push(addDays(afterIso, index));
      break;
    case 'every-n-days': {
      const step = Math.max(1, Math.floor(rule.interval));
      for (let index = 1; index <= count; index += 1) result.push(addDays(afterIso, step * index));
      break;
    }
    case 'weekly': {
      if (rule.weekdays.length === 0) break;
      let cursor = afterIso;
      while (result.length < count) {
        cursor = addDays(cursor, 1);
        const weekday = parseIsoDate(cursor).getDay();
        if (rule.weekdays.some((day) => day === weekday)) result.push(cursor);
      }
      break;
    }
    case 'monthly': {
      const day = parseIsoDate(afterIso).getDate();
      for (let index = 1; index <= count; index += 1) result.push(addMonths(afterIso, index, day));
      break;
    }
  }
  return result;
}

export function nextDueDate(recurrence: Recurrence, dueIso: string | null, closedIso: string): string | null {
  const base = recurrence.from === 'due' && dueIso !== null ? dueIso : closedIso;
  return nextOccurrences(recurrence.rule, base, 1)[0] ?? null;
}

export function describeRecurrence(recurrence: Recurrence): string {
  const { rule } = recurrence;
  switch (rule.kind) {
    case 'daily':
      return m.tasks.everyDay;
    case 'monthly':
      return m.tasks.everyMonth;
    case 'every-n-days':
      return rule.interval === 1 ? m.tasks.everyDay : m.tasks.everyDays({ days: rule.interval });
    case 'weekly': {
      const days = WEEKDAYS.filter((day) => rule.weekdays.includes(day)).map((day) => WEEKDAY_SHORT[day]);
      return days.length === 0 ? m.tasks.everyWeek : m.tasks.everyWeekOn({ days: days.join(', ') });
    }
  }
}
