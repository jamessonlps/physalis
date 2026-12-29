import { m } from '@physalis/i18n';
import type { AiBasisItem } from '@physalis/contracts';

import { isApiError } from '../core/errors';

export type AiActionKind = 'description' | 'subtasks' | 'filter';

export const NO_NEW_SUBTASKS_TEXT = m.chat.noNewSubtasks;

export const FILTER_NOT_UNDERSTOOD_TEXT = m.chat.filterNotUnderstood;

export function basisPhrases(basis: readonly AiBasisItem[], kind: AiActionKind): string[] {
  return basis.map((item) => {
    switch (item.kind) {
      case 'title':
        return m.chat.basisTitle;
      case 'parent':
        return m.chat.basisParent;
      case 'description':
        return m.chat.basisDescription;
      case 'subtasks':
        return kind === 'subtasks' || item.count === null ? m.chat.basisExistingSubtasks : m.chat.basisSubtasks({ count: item.count });
      case 'checklist':
        return m.chat.basisChecklist;
      case 'comments':
        return item.count === null ? m.chat.basisAllComments : m.chat.basisComments({ count: item.count });
      case 'fields':
        return m.chat.basisFields;
      case 'people':
        return m.chat.basisPeople;
      case 'tags':
        return m.chat.basisTags;
    }
  });
}

function notDoneOf(kind: AiActionKind): string {
  switch (kind) {
    case 'description':
      return m.chat.notDoneDescription;
    case 'subtasks':
      return m.chat.notDoneSubtasks;
    case 'filter':
      return m.chat.notDoneFilter;
  }
}

export function aiFailureText(error: unknown, kind: AiActionKind): string {
  const notDone = notDoneOf(kind);
  if (isApiError(error)) {
    if (error.reason === 'ai_daily_limit') return m.chat.aiDailyLimit({ notDone });
    if (error.reason === 'ai_too_many_calls') return m.chat.aiTooManyCalls({ notDone });
    if (error.reason === 'ai_policy_local_only') return m.chat.aiLocalOnly({ notDone });
    if (error.aiFailure === 'not_configured') return m.chat.aiNotConfigured({ notDone });
    if (error.aiFailure === 'timeout') return m.chat.aiTimeout({ notDone });
    if (error.aiFailure === 'invalid_output') return m.chat.aiInvalidOutput({ notDone });
    if (error.kind === 'not-found') return kind === 'filter' ? m.chat.aiListGone({ notDone }) : m.chat.aiTaskGone({ notDone });
    if (error.issues.some((issue) => issue.code === 'task_is_subtask')) return m.chat.aiIsSubtask({ notDone });
  }
  return m.chat.aiFailed({ notDone });
}

export type SubtaskCreation = { ok: true } | { ok: false; reason: 'not-found' } | { ok: false; reason: 'failed'; traceId: string | null };

export type SubtasksNotice = { ok: true; title: string } | { ok: false; title: string; description: string };

export function subtasksCreatedNotice(titles: readonly string[], created: readonly SubtaskCreation[], describeFailure: (traceId: string | null) => string): SubtasksNotice {
  const missing = titles.filter((_title, index) => created[index]?.ok !== true);
  if (missing.length === 0) return { ok: true, title: m.chat.subtasksCreated({ count: titles.length }) };
  const [failure] = created.filter((result): result is Exclude<SubtaskCreation, { ok: true }> => !result.ok);
  const reason = failure === undefined ? m.chat.subtaskTryAgain : failure.reason === 'not-found' ? m.chat.subtaskTaskGone : describeFailure(failure.traceId);
  const done = titles.length - missing.length;
  return {
    ok: false,
    title: done === 0 ? m.chat.noSubtaskCreated : m.chat.someSubtasksCreated({ done, total: titles.length }),
    description: m.chat.missingSubtasks({ reason, titles: missing.join('; ') }),
  };
}
