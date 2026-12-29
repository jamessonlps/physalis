import type { ReferencedItem } from '@physalis/contracts';
import { m } from '@physalis/i18n';
import type { DocMentionCandidate } from '@physalis/ui';

export const UNTITLED_DOC = m.docs.untitled;

export function toDocMentionCandidate(item: ReferencedItem): DocMentionCandidate {
  return { ref: item.ref, title: item.kind === 'doc' && item.title.trim() === '' ? UNTITLED_DOC : item.title };
}
