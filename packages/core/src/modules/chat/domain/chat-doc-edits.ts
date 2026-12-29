import { CHAT_EDIT_CHANGED_AFTER, CHAT_EDIT_NOT_APPLIED, type ChatDocEdit, type ChatDocEditStatus, type DocOperationError, type Locale } from '@physalis/contracts';

export const UNDO_CHAT_DOC_EDIT_OPERATION = 'undo_chat_doc_edit';

export function docOperationStatusOf(applied: boolean, errorCode: DocOperationError | null): ChatDocEditStatus {
  if (errorCode !== null) return { status: 'failed', code: errorCode };
  return applied ? { status: 'applied' } : { status: 'pending' };
}

export interface DocEditRevertCounts {
  readonly restored: number;
  readonly kept: number;
  readonly skipped: number;
  readonly pending: number;
}

export type DocEditRevertOutcome =
  | { readonly kind: 'revert'; readonly restored: number; readonly kept: number }
  | { readonly kind: 'refuse'; readonly code: typeof CHAT_EDIT_CHANGED_AFTER | typeof CHAT_EDIT_NOT_APPLIED };

export function docEditRevertOutcome(plan: DocEditRevertCounts): DocEditRevertOutcome {
  if (plan.restored >= 1) return { kind: 'revert', restored: plan.restored, kept: plan.kept };
  if (plan.kept > 0) return { kind: 'refuse', code: CHAT_EDIT_CHANGED_AFTER };
  return { kind: 'refuse', code: CHAT_EDIT_NOT_APPLIED };
}

const PLACE_TEXT: Readonly<Record<ChatDocEdit['docState'], string>> = {
  active: '',
  archived: '; the doc is in Archived',
  trash: '; the doc is in Trash',
  gone: '; the doc was permanently deleted',
};

const keptText = (count: number) => (count === 1 ? '1 passage changed later was left as is' : `${String(count)} passages changed later were left as is`);

function editStateText(edit: ChatDocEdit): string {
  if (edit.undo !== null) {
    if (edit.undo.status === 'failed') return `the undo was not applied to the doc (${edit.undo.code})`;
    return `undone by the person${edit.undo.kept === 0 ? '' : ` (${keptText(edit.undo.kept)})`}`;
  }
  switch (edit.edit.status) {
    case 'pending':
      return 'applying to the doc';
    case 'applied':
      return 'applied to the doc';
    case 'failed':
      return `not applied to the doc (${edit.edit.code})`;
  }
}

function editLine(edit: ChatDocEdit): string {
  return `[Brain edit on ${edit.ref}: ${editStateText(edit)}${PLACE_TEXT[edit.docState]}.]`;
}

export function docEditHistoryNote(edits: readonly ChatDocEdit[]): string {
  return edits.map(editLine).join('\n');
}

interface DocEditExportTexts {
  readonly prefix: string;
  readonly undoFailed: string;
  readonly undone: string;
  readonly editFailed: string;
}

const EXPORT_TEXT: Readonly<Record<Locale, DocEditExportTexts>> = {
  en: {
    prefix: 'Brain edit',
    undoFailed: ' (undo not applied)',
    undone: ' (undone)',
    editFailed: ' (not applied to doc)',
  },
  'pt-BR': {
    prefix: 'Edição do Brain',
    undoFailed: ' (o desfazer não entrou)',
    undone: ' (desfeita)',
    editFailed: ' (não entrou no doc)',
  },
};

export function docEditExportLine(edit: ChatDocEdit, locale: Locale): string {
  const texts = EXPORT_TEXT[locale];
  const what = `${edit.ref}${edit.docState === 'gone' ? '' : ` — ${edit.title}`}`;
  let suffix = '';
  if (edit.undo !== null) suffix = edit.undo.status === 'failed' ? texts.undoFailed : texts.undone;
  else if (edit.edit.status === 'failed') suffix = texts.editFailed;
  return `_${texts.prefix}: ${what}${suffix}._`;
}
