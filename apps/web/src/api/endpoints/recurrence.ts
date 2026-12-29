import type { RecurrenceRule, Recurrence } from '@physalis/ui';
import type { RecurrenceRule as ApiRecurrenceRule, Recurrence as ApiRecurrence } from '@physalis/contracts';

function toApiRule(rule: RecurrenceRule): ApiRecurrenceRule {
  switch (rule.kind) {
    case 'daily':
    case 'monthly':
      return { kind: rule.kind };
    case 'weekly':
      return { kind: 'weekly', weekdays: [...rule.weekdays] };
    case 'every-n-days':
      return { kind: 'every_n_days', interval: rule.interval };
  }
}

export function toApiRecurrence(recurrence: Recurrence): ApiRecurrence {
  return { rule: toApiRule(recurrence.rule), from: recurrence.from };
}
