import type { Weekday, RecurrenceRule, Recurrence } from '@physalis/ui';
import type { RecurrenceRule as ApiRecurrenceRule, Recurrence as ApiRecurrence } from '@physalis/contracts';

const WEEKDAYS: readonly Weekday[] = [0, 1, 2, 3, 4, 5, 6];

function isWeekday(day: number): day is Weekday {
  return WEEKDAYS.some((weekday) => weekday === day);
}

function toRule(rule: ApiRecurrenceRule): RecurrenceRule {
  switch (rule.kind) {
    case 'daily':
    case 'monthly':
      return { kind: rule.kind };
    case 'weekly':
      return { kind: 'weekly', weekdays: rule.weekdays.filter(isWeekday) };
    case 'every_n_days':
      return { kind: 'every-n-days', interval: rule.interval };
  }
}

export function toRecurrence(recurrence: ApiRecurrence | null): Recurrence | null {
  return recurrence === null ? null : { rule: toRule(recurrence.rule), from: recurrence.from };
}
