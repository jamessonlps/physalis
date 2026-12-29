import { m } from '@physalis/i18n';
import { DOC_VERSION_FIRST_LABEL, formatDateTime, formatList, type Actor, type DocVersionRefusal, type DocVersionSource } from '@physalis/ui';

export type DocVersionOriginInput =
  | { kind: 'session'; sessionName: string }
  | { kind: 'restore'; createdAt: string }
  | { kind: 'brain' }
  | { kind: 'none' };

function authorName(actor: Actor): string {
  return actor.isCurrentUser === true ? m.docs.versionAuthorYou : actor.name;
}

export const DOC_VERSION_EDITOR_WITHOUT_AUTHOR = m.docs.versionByEditor;
export const DOC_VERSION_BRAIN = 'Brain';
export const DOC_VERSION_BRAIN_UNDONE = m.docs.versionBrainUndone;
export const DOC_VERSION_UNDONE = m.docs.versionUndone;
export const DOC_VERSION_RESTORED_UNKNOWN = m.docs.versionRestoredUnknown;
export const DOC_VERSION_STILL_RESTORING = m.docs.versionStillRestoring;
export const DOC_VERSION_UNCHANGED_TEXT = m.docs.versionSameCurrent;

export function docVersionLabel(input: { source: DocVersionSource; authors: readonly Actor[]; origin: DocVersionOriginInput }): string {
  switch (input.source) {
    case 'baseline':
      return DOC_VERSION_FIRST_LABEL;
    case 'editor':
      return input.authors.length === 0 ? DOC_VERSION_EDITOR_WITHOUT_AUTHOR : formatList(input.authors.map(authorName));
    case 'mcp': {
      const [agent] = input.authors;
      const name = agent === undefined ? m.docs.versionAgent : m.docs.versionAgentNamed({ name: agent.name });
      return input.origin.kind === 'session' ? m.docs.versionConnection({ agent: name, connection: input.origin.sessionName }) : name;
    }
    case 'brain':
      return DOC_VERSION_BRAIN;
    case 'restore':
      return input.origin.kind === 'restore' ? m.docs.versionRestoredFrom({ time: formatDateTime(input.origin.createdAt) }) : DOC_VERSION_RESTORED_UNKNOWN;
    case 'undo':
      return undoLabel(input.origin);
  }
}

function undoLabel(origin: DocVersionOriginInput): string {
  switch (origin.kind) {
    case 'session':
      return m.docs.versionUndonePeriod({ name: origin.sessionName });
    case 'brain':
      return DOC_VERSION_BRAIN_UNDONE;
    case 'restore':
    case 'none':
      return DOC_VERSION_UNDONE;
  }
}

const REFUSAL_CODES: Readonly<Record<string, DocVersionRefusal>> = {
  changed_after: 'changed_after',
  too_big: 'too_big',
  doc_not_found: 'doc_not_found',
  doc_changed: 'doc_changed',
  invalid_content: 'invalid_content',
  text_not_found: 'text_not_found',
  ambiguous_match: 'ambiguous_match',
  apply_failed: 'apply_failed',
};

export function docVersionRefusalOf(code: string | null): DocVersionRefusal {
  return (code === null ? undefined : REFUSAL_CODES[code]) ?? 'apply_failed';
}
