import { m } from '@physalis/i18n';
import { isApiError, writeFailureOf, type WriteFailure } from '../core/errors';

export const REMINDER_FAILED_TEXT = m.tasks.noticeNotSent;

export const REMINDER_REFUSAL_TEXT = {
  in_the_past: m.tasks.timeInPast,
  due_date_required: m.tasks.needsDueDate,
  task_archived: m.tasks.reminderTaskArchived,
} as const;

export function reminderRefusalText(error: unknown): string | null {
  if (!isApiError(error) || error.kind !== 'validation') return null;
  for (const issue of error.issues) {
    if (issue.code === 'in_the_past' || issue.code === 'due_date_required' || issue.code === 'task_archived') return REMINDER_REFUSAL_TEXT[issue.code];
  }
  return null;
}

export type ReminderAddResult = { ok: true } | { ok: false; reason: 'refused'; message: string } | ({ ok: false } & WriteFailure);

export function reminderAddFailureOf(error: unknown): Exclude<ReminderAddResult, { ok: true }> {
  const message = reminderRefusalText(error);
  if (message !== null) return { ok: false, reason: 'refused', message };
  return { ok: false, ...writeFailureOf(error) };
}
