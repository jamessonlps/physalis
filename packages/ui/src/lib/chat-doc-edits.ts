import { m } from '@physalis/i18n';
import type { ChatDocEditItem, DocOperationErrorItem } from '#lib/domain';

export type ChatDocEditViewState = 'pending' | 'applied' | 'failed' | 'undoing' | 'undone' | 'undo-failed';

export interface ChatDocEditView {
  state: ChatDocEditViewState;
  canUndo: boolean;
}

export function docEditViewState(item: ChatDocEditItem, local: { undoing: boolean }): ChatDocEditView {
  const active = item.docState === 'active';
  if (item.undo !== null) {
    const state: ChatDocEditViewState = item.undo.status === 'applied' ? 'undone' : item.undo.status === 'failed' ? 'undo-failed' : 'undoing';
    return { state, canUndo: false };
  }
  if (local.undoing) return { state: 'undoing', canUndo: false };
  if (item.edit.status === 'failed') return { state: 'failed', canUndo: false };
  if (item.edit.status === 'pending' && active) return { state: 'pending', canUndo: false };
  return { state: 'applied', canUndo: active };
}

const VIEW_STATE_TEXT: Record<ChatDocEditViewState, string> = {
  pending: m.chat.docEditPending,
  applied: m.chat.docEditApplied,
  failed: m.chat.docEditFailed,
  undoing: m.chat.undoing,
  undone: m.chat.undone,
  'undo-failed': m.chat.docEditUndoFailed,
};

export function docEditStateText(state: ChatDocEditViewState): string {
  return VIEW_STATE_TEXT[state];
}

const OPERATION_ERROR_TEXT: Record<DocOperationErrorItem, string> = {
  too_big: m.chat.docErrorTooBig,
  doc_not_found: m.chat.docErrorNotFound,
  invalid_content: m.chat.docErrorInvalid,
  text_not_found: m.chat.docErrorTextNotFound,
  ambiguous_match: m.chat.docErrorAmbiguous,
  apply_failed: m.chat.docErrorApply,
  changed_after: m.chat.docErrorChanged,
};

export function docOperationErrorText(code: DocOperationErrorItem): string {
  return OPERATION_ERROR_TEXT[code];
}

export function docEditKeptText(kept: number): string {
  return m.chat.docEditKept({ count: kept });
}

export function docEditHistoryHint(): string {
  return m.chat.docEditHistory;
}

export function docEditDetailText(item: ChatDocEditItem, state: ChatDocEditViewState): string | null {
  if (state === 'failed' && item.edit.status === 'failed') return docOperationErrorText(item.edit.code);
  if (state === 'undo-failed' && item.undo?.status === 'failed') return `${docOperationErrorText(item.undo.code)} ${docEditHistoryHint()}`;
  if (state === 'undone' && item.undo !== null && item.undo.kept > 0) return docEditKeptText(item.undo.kept);
  return null;
}

export function docEditVerbText(): string {
  return m.chat.docEditVerb;
}

export function docEditHeaderText(item: Pick<ChatDocEditItem, 'ref' | 'title' | 'docState'>): string {
  return item.docState === 'gone' ? `${docEditVerbText()} ${item.ref}` : `${docEditVerbText()} ${item.ref} · ${item.title}`;
}
