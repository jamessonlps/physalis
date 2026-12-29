import { ChatDocAction, type ChatDocActionKind, type ChatDocCardState, type Locale } from '@physalis/contracts';
import { z } from 'zod';

export const CHAT_DOC_ACTION_OPERATION = 'chat_doc_action';

export const UNDO_CHAT_DOC_ACTION_OPERATION = 'undo_chat_doc_action';

export const ChatDocLifecycleState = z.enum(['active', 'archived', 'trash', 'archived_trash']);
export type ChatDocLifecycleState = z.infer<typeof ChatDocLifecycleState>;

export function docLifecycleState(archived: boolean, deleted: boolean): ChatDocLifecycleState {
  if (deleted) return archived ? 'archived_trash' : 'trash';
  return archived ? 'archived' : 'active';
}

export function actionStates(action: ChatDocActionKind, archivedAfter: boolean): { readonly before: ChatDocLifecycleState; readonly after: ChatDocLifecycleState } {
  switch (action) {
    case 'archive':
      return { before: 'active', after: 'archived' };
    case 'restore':
      return { before: 'archived', after: 'active' };
    case 'delete':
      return archivedAfter ? { before: 'archived', after: 'archived_trash' } : { before: 'active', after: 'trash' };
    case 'restore_from_trash':
      return archivedAfter ? { before: 'archived_trash', after: 'archived' } : { before: 'trash', after: 'active' };
  }
}

export const INVERSE_DOC_ACTION: Readonly<Record<ChatDocActionKind, ChatDocActionKind>> = {
  archive: 'restore',
  restore: 'archive',
  delete: 'restore_from_trash',
  restore_from_trash: 'delete',
};

export function cardStateOf(state: ChatDocLifecycleState): ChatDocCardState {
  if (state === 'trash' || state === 'archived_trash') return 'trash';
  return state;
}

export const ChatDocActionResult = z.strictObject({ kind: z.literal('applied'), action: ChatDocAction });
export type ChatDocActionResult = z.infer<typeof ChatDocActionResult>;

const ACTION_TEXT: Readonly<Record<ChatDocActionKind, string>> = {
  archive: 'archived',
  delete: 'moved to Trash',
  restore: 'restored from Archived',
  restore_from_trash: 'restored from Trash',
};

const PLACE_TEXT: Readonly<Record<ChatDocCardState, string>> = {
  active: 'the doc is active',
  archived: 'the doc is in Archived',
  trash: 'the doc is in Trash',
  gone: 'the doc was permanently deleted',
};

function actionLine(action: ChatDocAction): string {
  const undone = action.state === 'undone' ? ', undone by the person' : '';
  return `[Brain action on ${action.ref}: ${ACTION_TEXT[action.action]}${undone}; now ${PLACE_TEXT[action.docState]}.]`;
}

export function docActionHistoryNote(actions: readonly ChatDocAction[]): string {
  return actions.map(actionLine).join('\n');
}

interface DocActionExportTexts {
  readonly prefix: string;
  readonly action: Readonly<Record<ChatDocActionKind, string>>;
  readonly undone: string;
}

const EXPORT_TEXT: Readonly<Record<Locale, DocActionExportTexts>> = {
  en: {
    prefix: 'Brain action',
    action: {
      archive: 'Archived',
      delete: 'Moved to Trash',
      restore: 'Restored from Archived',
      restore_from_trash: 'Restored from Trash',
    },
    undone: ' (undone)',
  },
  'pt-BR': {
    prefix: 'Ação do Brain',
    action: {
      archive: 'Arquivou',
      delete: 'Mandou para a Lixeira',
      restore: 'Restaurou de Arquivadas',
      restore_from_trash: 'Restaurou da Lixeira',
    },
    undone: ' (desfeita)',
  },
};

export function docActionExportLine(action: ChatDocAction, locale: Locale): string {
  const texts = EXPORT_TEXT[locale];
  const what = `${texts.action[action.action]} ${action.ref}${action.docState === 'gone' ? '' : ` — ${action.title}`}`;
  return `_${texts.prefix}: ${what}${action.state === 'undone' ? texts.undone : ''}._`;
}
