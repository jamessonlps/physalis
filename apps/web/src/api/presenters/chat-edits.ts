import { m } from '@physalis/i18n';
import { CHAT_EDIT_ALREADY_UNDONE, CHAT_EDIT_CHANGED_AFTER, CHAT_EDIT_NOT_APPLIED, type ChatEditOccurrence } from '@physalis/contracts';

import { isApiError } from '../core/errors';

export function undoOccurrenceText(occurrence: ChatEditOccurrence | undefined): string | null {
  if (occurrence === undefined) return null;
  return occurrence.outcome === 'archived'
    ? m.chat.occurrenceArchived({ ref: occurrence.ref })
    : m.chat.occurrenceKept({ ref: occurrence.ref });
}

export type UndoEditFailure = { reason: 'changed-after' } | { reason: 'not-found' } | { reason: 'failed'; traceId: string | null };

export function undoEditFailureOf(error: unknown): UndoEditFailure {
  if (!isApiError(error)) return { reason: 'failed', traceId: null };
  if (error.kind === 'not-found') return { reason: 'not-found' };
  if (error.kind === 'validation' && error.issues.some((issue) => issue.code === CHAT_EDIT_CHANGED_AFTER)) return { reason: 'changed-after' };
  return { reason: 'failed', traceId: error.traceId };
}

export function undoDocActionFailureText(failure: UndoEditFailure): string {
  switch (failure.reason) {
    case 'changed-after':
      return m.chat.undoDocChanged;
    case 'not-found':
      return m.chat.undoActionGone;
    case 'failed':
      return m.chat.undoFailed;
  }
}

export function undoStructureActionFailureText(failure: UndoEditFailure): string {
  switch (failure.reason) {
    case 'changed-after':
      return m.chat.undoStructureChanged;
    case 'not-found':
      return m.chat.undoActionGone;
    case 'failed':
      return m.chat.undoFailed;
  }
}

export function undoEditFailureText(failure: UndoEditFailure): string {
  switch (failure.reason) {
    case 'changed-after':
      return m.chat.undoTaskChanged;
    case 'not-found':
      return m.chat.undoEditGone;
    case 'failed':
      return m.chat.undoFailed;
  }
}

export type UndoDocEditFailure =
  | { reason: 'changed-after' }
  | { reason: 'not-applied' }
  | { reason: 'already-undone' }
  | { reason: 'not-found' }
  | { reason: 'failed'; traceId: string | null };

const DOC_EDIT_REFUSALS: Readonly<Record<string, UndoDocEditFailure>> = {
  [CHAT_EDIT_CHANGED_AFTER]: { reason: 'changed-after' },
  [CHAT_EDIT_NOT_APPLIED]: { reason: 'not-applied' },
  [CHAT_EDIT_ALREADY_UNDONE]: { reason: 'already-undone' },
};

export function undoDocEditFailureOf(error: unknown): UndoDocEditFailure {
  if (!isApiError(error)) return { reason: 'failed', traceId: null };
  if (error.kind === 'not-found') return { reason: 'not-found' };
  if (error.kind === 'validation') {
    const refusal = error.issues.map((issue) => DOC_EDIT_REFUSALS[issue.code]).find((known) => known !== undefined);
    if (refusal !== undefined) return refusal;
  }
  return { reason: 'failed', traceId: error.traceId };
}

export function undoDocEditFailureText(failure: UndoDocEditFailure): string {
  switch (failure.reason) {
    case 'changed-after':
      return m.chat.undoDocEditChanged;
    case 'not-applied':
      return m.chat.undoDocEditNotApplied;
    case 'already-undone':
      return m.chat.undoDocEditAlready;
    case 'not-found':
      return m.chat.undoDocEditGone;
    case 'failed':
      return m.chat.undoFailed;
  }
}
