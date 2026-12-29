import { m } from '@physalis/i18n';

import { REFERENCE_ORIGINS, type ItemReferenceRow, type ReferenceOrigin } from '#lib/model/references';

export const ORIGIN_LABEL: Record<ReferenceOrigin, string> = {
  linked: m.docs.originLinked,
  mentions: m.docs.originMentions,
  mentioned_by: m.docs.originMentionedBy,
};

export function originMarks(origins: readonly ReferenceOrigin[]): { origin: ReferenceOrigin; label: string }[] {
  return REFERENCE_ORIGINS.filter((origin) => origins.includes(origin)).map((origin) => ({ origin, label: ORIGIN_LABEL[origin] }));
}

export const MENTION_ONLY_HINT = m.docs.mentionOnlyHint;
export const MENTION_ONLY_NOTE = m.docs.mentionOnlyNote;

export function isMentionOnly(row: Pick<ItemReferenceRow, 'origins'>): boolean {
  return !row.origins.includes('linked');
}

export function hasMentionOnlyRows(rows: readonly Pick<ItemReferenceRow, 'origins'>[]): boolean {
  return rows.some(isMentionOnly);
}

export function unlinkIdOf(row: Pick<ItemReferenceRow, 'origins' | 'linkId'>, canUnlink: boolean): string | null {
  return canUnlink && row.origins.includes('linked') ? row.linkId : null;
}

export interface DocReferenceSections {
  linkedTasks: ItemReferenceRow[];
  mentionedIn: ItemReferenceRow[];
  cited: ItemReferenceRow[];
}

export function docReferenceSections(rows: readonly ItemReferenceRow[]): DocReferenceSections {
  return {
    linkedTasks: rows.filter((row) => row.kind === 'task' && row.origins.includes('linked')),
    mentionedIn: rows.filter((row) => row.origins.includes('mentioned_by')),
    cited: rows.filter((row) => row.origins.includes('mentions')),
  };
}

export const DOC_REFERENCES_TITLE = m.docs.referencesTitle;
export const DOC_REFERENCES_DESCRIPTION = m.docs.referencesDescription;
export const DOC_REFERENCES_LINKED_TITLE = m.docs.referencesLinked;
export const DOC_REFERENCES_MENTIONED_TITLE = m.docs.referencesMentioned;
export const DOC_REFERENCES_CITED_TITLE = m.docs.referencesCited;
export const DOC_REFERENCES_LINKED_EMPTY = m.docs.referencesLinkedEmpty;
export const DOC_REFERENCES_MENTIONED_EMPTY = m.docs.referencesMentionedEmpty;
export const DOC_REFERENCES_CITED_EMPTY = m.docs.referencesCitedEmpty;
export const LINK_TASK_LABEL = m.docs.linkTask;
export const LINK_DOC_LABEL = m.docs.linkDoc;
export const SHOW_MORE_LABEL = m.docs.showMore;
export const LOADING_MORE_LABEL = m.docs.loadingMore;
export const ALREADY_LINKED_LABEL = m.docs.alreadyLinked;
export const TASK_DOCS_TITLE = m.docs.docsGroup;
export const TASK_DOCS_EMPTY = m.docs.taskDocsEmpty;
export const TASK_DOCS_ERROR = m.docs.taskDocsError;
export const REFERENCES_ERROR = m.docs.referencesError;
export const RETRY_LABEL = m.common.tryAgain;

export function unlinkLabel(ref: string): string {
  return m.docs.unlink({ ref });
}

export type ReferenceBody = 'loading' | 'error' | 'empty' | 'list';

export function referenceBody(state: 'loading' | 'ready' | 'error', itemCount: number): ReferenceBody {
  if (state === 'loading') return 'loading';
  if (state === 'error') return 'error';
  return itemCount === 0 ? 'empty' : 'list';
}

export function showTaskDocsSection(group: { state: 'loading' | 'ready' | 'error'; itemCount: number; canLink: boolean } | undefined): boolean {
  if (group === undefined) return false;
  return group.itemCount > 0 || group.state !== 'ready' || group.canLink;
}

export function showMoreLabel(loadingMore: boolean): string {
  return loadingMore ? LOADING_MORE_LABEL : SHOW_MORE_LABEL;
}

export function referencesButton(group: { total: number } | undefined): { label: string; count: number | null } | null {
  if (group === undefined) return null;
  return { label: DOC_REFERENCES_TITLE, count: group.total > 0 ? group.total : null };
}

export function isAlreadyLinked(ref: string, existing: readonly string[]): boolean {
  return existing.includes(ref);
}
