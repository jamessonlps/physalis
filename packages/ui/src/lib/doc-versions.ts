import { m } from '@physalis/i18n';

import { formatDateTime, formatRelativeTime, formatShortDate } from '#lib/format';
import type {
  DocVersionChanges,
  DocVersionCompareMode,
  DocVersionEntry,
  DocVersionHunkView,
  DocVersionRefusal,
  DocVersionRestoreState,
  DocVersionRestoreTarget,
} from '#lib/model/doc-versions';

export const DOC_VERSIONS_TITLE = m.docs.versionsTitle;
export const DOC_VERSIONS_DESCRIPTION = m.docs.versionsDescription;
export const DOC_VERSION_RESTORE_LABEL = m.docs.versionRestore;
export const DOC_VERSION_RESTORE_HUNK_LABEL = m.docs.versionRestoreHunk;
export const DOC_VERSION_COMPARE_PREVIOUS_LABEL = m.docs.versionComparePrevious;
export const DOC_VERSION_COMPARE_CURRENT_LABEL = m.docs.versionCompareCurrent;
export const DOC_VERSION_LOAD_MORE_LABEL = m.common.loadMore;
export const DOC_VERSION_FIRST_LABEL = m.docs.versionFirst;
export const DOC_VERSION_RESTORING_LABEL = m.docs.versionRestoring;
export const DOC_VERSION_RESTORED_TOAST = m.docs.versionRestored;
export const DOC_VERSION_CURRENT_BADGE = m.docs.versionCurrent;
export const DOC_VERSION_BACK_LABEL = m.docs.versionBack;
export const DOC_VERSION_TEXT_HEADING = m.docs.versionText;
export const DOC_VERSION_RETRY_LABEL = m.common.tryAgain;

export const DOC_VERSION_RESTORE_CONFIRM_TITLE = m.docs.versionConfirmTitle;
export const DOC_VERSION_RESTORE_CONFIRM_DESCRIPTION = m.docs.versionConfirmDescription;
export const DOC_VERSION_RESTORE_CONFIRM_LABEL = m.docs.versionConfirm;

export const DOC_VERSIONS_EMPTY_TITLE = m.docs.versionsEmptyTitle;
export const DOC_VERSIONS_EMPTY_DESCRIPTION = m.docs.versionsEmptyDescription;
export const DOC_VERSIONS_ERROR_TITLE = m.docs.versionsError;
export const DOC_VERSION_ERROR_TITLE = m.docs.versionError;
export const DOC_VERSIONS_ERROR_DESCRIPTION = m.docs.versionsErrorDescription;
export const DOC_VERSIONS_READ_ONLY_NOTE = m.docs.versionsReadOnly;
export const DOC_VERSION_NO_CHANGES = m.docs.versionNoChanges;
export const DOC_VERSION_NO_DIFFERENCE_PREVIOUS = m.docs.versionSamePrevious;
export const DOC_VERSION_NO_DIFFERENCE_CURRENT = m.docs.versionSameCurrent;
export const DOC_VERSION_CURRENT_SIDE = m.docs.versionCurrentSide;
export const DOC_VERSION_VERSION_SIDE = m.docs.versionSide;

export const DOC_VERSION_REFUSED_CHANGED_AFTER = m.docs.refusedChangedAfter;
export const DOC_VERSION_REFUSED_TOO_BIG = m.docs.refusedTooBig;
export const DOC_VERSION_REFUSED_DOC_GONE = m.docs.refusedDocGone;
export const DOC_VERSION_REFUSED_DOC_CHANGED = m.docs.refusedDocChanged;
export const DOC_VERSION_REFUSED_FAILED = m.docs.refusedFailed;

const REFUSALS: Readonly<Record<DocVersionRefusal, string>> = {
  changed_after: DOC_VERSION_REFUSED_CHANGED_AFTER,
  too_big: DOC_VERSION_REFUSED_TOO_BIG,
  doc_not_found: DOC_VERSION_REFUSED_DOC_GONE,
  doc_changed: DOC_VERSION_REFUSED_DOC_CHANGED,
  invalid_content: DOC_VERSION_REFUSED_FAILED,
  text_not_found: DOC_VERSION_REFUSED_FAILED,
  ambiguous_match: DOC_VERSION_REFUSED_FAILED,
  apply_failed: DOC_VERSION_REFUSED_FAILED,
};

export function docVersionRefusalText(reason: DocVersionRefusal): string {
  return REFUSALS[reason];
}

export function docVersionAccessibleName(entry: DocVersionEntry): string {
  return m.docs.versionName({ seq: entry.seq, label: entry.label, time: formatDateTime(entry.createdAt) });
}

export function dayInTimeZone(isoDateTime: string, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', ...(timeZone === undefined ? {} : { timeZone }) }).format(new Date(isoDateTime));
}

export interface DocVersionDay {
  day: string;
  label: string;
  entries: DocVersionEntry[];
}

export function groupVersionsByDay(entries: readonly DocVersionEntry[], now: string, timeZone?: string): DocVersionDay[] {
  const today = dayInTimeZone(now, timeZone);
  const days: DocVersionDay[] = [];
  for (const entry of entries) {
    const day = dayInTimeZone(entry.createdAt, timeZone);
    const last = days.at(-1);
    if (last?.day === day) last.entries.push(entry);
    else days.push({ day, label: formatShortDate(day, today), entries: [entry] });
  }
  return days;
}

export function docVersionChangesText(changes: DocVersionChanges): string {
  const plus = changes.added + changes.changed;
  const minus = changes.removed + changes.changed;
  const touched = changes.added + changes.removed + changes.changed;
  if (touched === 0) return DOC_VERSION_NO_CHANGES;
  const parts = [plus > 0 ? `+${String(plus)}` : null, minus > 0 ? `−${String(minus)}` : null].filter((part) => part !== null);
  return m.docs.versionBlocks({ parts: parts.join(' '), count: touched });
}

export function docVersionTime(isoDateTime: string, now: string): { relative: string; absolute: string } {
  return { relative: formatRelativeTime(isoDateTime, now), absolute: formatDateTime(isoDateTime) };
}

export interface DocVersionDiffLine {
  sign: '−' | '+';
  tone: 'removed' | 'added';
  markdown: string;
}

export function docVersionDiffLines(hunk: DocVersionHunkView): DocVersionDiffLine[] {
  return [
    ...hunk.before.map((block) => ({ sign: '−' as const, tone: 'removed' as const, markdown: block.markdown })),
    ...hunk.after.map((block) => ({ sign: '+' as const, tone: 'added' as const, markdown: block.markdown })),
  ];
}

export type DocVersionRestoreEvent =
  | { kind: 'start'; target: DocVersionRestoreTarget }
  | { kind: 'refuse'; reason: DocVersionRefusal }
  | { kind: 'succeed' }
  | { kind: 'reset' };

export function nextDocVersionRestoreState(state: DocVersionRestoreState, event: DocVersionRestoreEvent): DocVersionRestoreState {
  switch (event.kind) {
    case 'start':
      return state.kind === 'restoring' ? state : { kind: 'restoring', target: event.target };
    case 'refuse':
      return state.kind === 'restoring' ? { kind: 'refused', reason: event.reason } : state;
    case 'succeed':
      return state.kind === 'restoring' ? { kind: 'restored' } : state;
    case 'reset':
      return { kind: 'idle' };
  }
}

export function canRestoreVersion(input: { entry: DocVersionEntry; readOnly: boolean; restore: DocVersionRestoreState }): boolean {
  return !input.entry.current && !input.readOnly && input.restore.kind !== 'restoring';
}

export function canRestoreHunk(input: { compare: DocVersionCompareMode; hunk: DocVersionHunkView; readOnly: boolean; restore: DocVersionRestoreState }): boolean {
  return input.compare === 'current' && input.hunk.id.startsWith('c:') && !input.readOnly && input.restore.kind !== 'restoring';
}

export function showLoadMore(input: { hasMore: boolean; loadingMore: boolean }): boolean {
  return input.hasMore && !input.loadingMore;
}

export function isRestoring(state: DocVersionRestoreState, target: DocVersionRestoreTarget): boolean {
  if (state.kind !== 'restoring') return false;
  return state.target.kind === 'version' ? target.kind === 'version' : target.kind === 'hunk' && target.hunkId === state.target.hunkId;
}
