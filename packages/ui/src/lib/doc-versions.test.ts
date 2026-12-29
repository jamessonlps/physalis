import { describe, expect, it } from 'vitest';

import type { DocVersionEntry, DocVersionHunkView, DocVersionRefusal, DocVersionRestoreState } from '#lib/domain';

import {
  DOC_VERSION_COMPARE_CURRENT_LABEL,
  DOC_VERSION_COMPARE_PREVIOUS_LABEL,
  DOC_VERSION_FIRST_LABEL,
  DOC_VERSION_LOAD_MORE_LABEL,
  DOC_VERSION_NO_CHANGES,
  DOC_VERSION_RESTORE_CONFIRM_DESCRIPTION,
  DOC_VERSION_RESTORE_HUNK_LABEL,
  DOC_VERSION_RESTORE_LABEL,
  DOC_VERSION_RESTORED_TOAST,
  DOC_VERSION_RESTORING_LABEL,
  DOC_VERSIONS_TITLE,
  canRestoreHunk,
  canRestoreVersion,
  dayInTimeZone,
  docVersionAccessibleName,
  docVersionChangesText,
  docVersionDiffLines,
  docVersionRefusalText,
  docVersionTime,
  groupVersionsByDay,
  isRestoring,
  nextDocVersionRestoreState,
  showLoadMore,
} from './doc-versions';

const CURRENT_HUNKS: DocVersionHunkView[] = [
  { id: 'c:2222222222222222', kind: 'changed', before: [{ id: 'b2', markdown: 'The search joins the lexical and semantic layers.' }], after: [{ id: 'b2', markdown: 'The search joins the lexical and semantic layers with RRF.' }] },
  { id: 'c:3333333333333333', kind: 'added', before: [], after: [{ id: 'b9', markdown: 'Next step: measure the golden set.' }] },
];

const REFUSALS: readonly DocVersionRefusal[] = ['changed_after', 'too_big', 'doc_not_found', 'doc_changed', 'invalid_content', 'text_not_found', 'ambiguous_match', 'apply_failed'];

describe('[ui:doc-version-texts] the texts of the version history', () => {
  it('[ui:doc-version-texts] the fixed texts follow the writing guide (capital letter only at the start, no final period on labels)', () => {
    const labels = [
      DOC_VERSIONS_TITLE,
      DOC_VERSION_RESTORE_LABEL,
      DOC_VERSION_RESTORE_HUNK_LABEL,
      DOC_VERSION_COMPARE_PREVIOUS_LABEL,
      DOC_VERSION_COMPARE_CURRENT_LABEL,
      DOC_VERSION_LOAD_MORE_LABEL,
      DOC_VERSION_FIRST_LABEL,
      DOC_VERSION_RESTORED_TOAST,
    ];
    expect(labels).toEqual([
      'Version history',
      'Restore this version',
      'Restore this passage',
      'What changed',
      'Compare with current',
      'Load more',
      'First saved version',
      'Version restored',
    ]);
    for (const label of labels) {
      expect(label.slice(1)).toBe(label.slice(1).toLowerCase());
      expect(label.endsWith('.')).toBe(false);
    }
    expect(DOC_VERSION_RESTORING_LABEL).toBe('Restoring…');
    expect(DOC_VERSION_RESTORE_CONFIRM_DESCRIPTION).toBe('The current text will be replaced with this version. The version you have now stays in the history.');
  });

  it('[ui:doc-version-texts] every refusal has its phrase, a sentence with a final period', () => {
    expect(REFUSALS.map((reason) => docVersionRefusalText(reason))).toEqual([
      'The doc changed in this passage. Compare again.',
      'This version would make the doc larger than the limit.',
      'The doc was archived or deleted.',
      'The doc changed since you opened the history. Compare again.',
      "Couldn't restore this version. Try again.",
      "Couldn't restore this version. Try again.",
      "Couldn't restore this version. Try again.",
      "Couldn't restore this version. Try again.",
    ]);
  });

  it('[ui:doc-version-texts] the accessible name of a version says its number, its phrase and its date', () => {
    const first: DocVersionEntry = {
      id: 'v-7',
      seq: 7,
      source: 'editor',
      label: 'You',
      authors: [],
      createdAt: '2026-10-27T14:12:00-03:00',
      updatedAt: '2026-10-27T14:20:00-03:00',
      changes: { added: 1, removed: 0, changed: 1 },
      current: true,
      conversationId: null,
    };
    expect(docVersionAccessibleName(first)).toBe('Version 7, You, Oct 27, 2026 at 2:12 PM');
  });
});

describe('[ui:doc-version-rules] the rules of the version history', () => {
  const entry = (id: string, createdAt: string, current = false): DocVersionEntry => ({
    id,
    seq: 1,
    source: 'editor',
    label: 'You',
    authors: [],
    createdAt,
    updatedAt: createdAt,
    changes: { added: 0, removed: 0, changed: 0 },
    current,
    conversationId: null,
  });

  it('[ui:doc-version-rules] the versions are grouped by day in the reader time zone, keeping the order', () => {
    const now = '2026-10-27T14:30:00-03:00';
    const entries = [entry('a', '2026-10-27T01:00:00-03:00'), entry('b', '2026-10-26T23:30:00-03:00'), entry('c', '2026-10-26T08:00:00-03:00'), entry('d', '2025-12-31T10:00:00-03:00')];
    expect(groupVersionsByDay(entries, now, 'America/Sao_Paulo').map((day) => [day.label, day.entries.map((item) => item.id)])).toEqual([
      ['Today', ['a']],
      ['Yesterday', ['b', 'c']],
      ['Dec 31, 2025', ['d']],
    ]);
    expect(groupVersionsByDay(entries, now, 'UTC').map((day) => day.entries.map((item) => item.id))).toEqual([['a', 'b'], ['c'], ['d']]);
    expect(dayInTimeZone('2026-10-27T02:00:00Z', 'America/Sao_Paulo')).toBe('2026-10-26');
    expect(dayInTimeZone('2026-10-27T12:00:00Z')).toMatch(/^2026-10-2[67]$/);
    expect(groupVersionsByDay([], now)).toEqual([]);
  });

  it('[ui:doc-version-rules] the summary of the blocks: the typographic minus and the plural', () => {
    expect(docVersionChangesText({ added: 2, removed: 1, changed: 0 })).toBe('+2 −1 blocks');
    expect(docVersionChangesText({ added: 1, removed: 0, changed: 0 })).toBe('+1 block');
    expect(docVersionChangesText({ added: 0, removed: 1, changed: 0 })).toBe('−1 block');
    expect(docVersionChangesText({ added: 0, removed: 0, changed: 1 })).toBe('+1 −1 block');
    expect(docVersionChangesText({ added: 0, removed: 0, changed: 0 })).toBe(DOC_VERSION_NO_CHANGES);
  });

  it('[ui:doc-version-rules] the time is relative on the screen and absolute in the title', () => {
    expect(docVersionTime('2026-10-27T14:25:00-03:00', '2026-10-27T14:30:00-03:00')).toEqual({ relative: '5 min ago', absolute: 'Oct 27, 2026 at 2:25 PM' });
  });

  it('[ui:doc-version-rules] the lines of a passage carry the sign besides the color', () => {
    const [changed, added] = CURRENT_HUNKS;
    if (changed === undefined || added === undefined) throw new Error('no hunks');
    expect(docVersionDiffLines(changed)).toEqual([
      { sign: '−', tone: 'removed', markdown: 'The search joins the lexical and semantic layers.' },
      { sign: '+', tone: 'added', markdown: 'The search joins the lexical and semantic layers with RRF.' },
    ]);
    expect(docVersionDiffLines(added).map((line) => line.sign)).toEqual(['+']);
  });

  it('[ui:doc-version-rules] each transition of the restore state machine', () => {
    const idle: DocVersionRestoreState = { kind: 'idle' };
    const restoring = nextDocVersionRestoreState(idle, { kind: 'start', target: { kind: 'version' } });
    expect(restoring).toEqual({ kind: 'restoring', target: { kind: 'version' } });
    expect(nextDocVersionRestoreState(restoring, { kind: 'start', target: { kind: 'hunk', hunkId: 'c:1' } })).toBe(restoring);
    expect(nextDocVersionRestoreState(restoring, { kind: 'succeed' })).toEqual({ kind: 'restored' });
    expect(nextDocVersionRestoreState(restoring, { kind: 'refuse', reason: 'changed_after' })).toEqual({ kind: 'refused', reason: 'changed_after' });
    expect(nextDocVersionRestoreState(idle, { kind: 'succeed' })).toBe(idle);
    expect(nextDocVersionRestoreState(idle, { kind: 'refuse', reason: 'too_big' })).toBe(idle);
    const refused = nextDocVersionRestoreState(restoring, { kind: 'refuse', reason: 'doc_changed' });
    expect(nextDocVersionRestoreState(refused, { kind: 'start', target: { kind: 'hunk', hunkId: 'c:1' } })).toEqual({ kind: 'restoring', target: { kind: 'hunk', hunkId: 'c:1' } });
    expect(nextDocVersionRestoreState(refused, { kind: 'reset' })).toEqual(idle);
    expect(isRestoring(restoring, { kind: 'version' })).toBe(true);
    expect(isRestoring(restoring, { kind: 'hunk', hunkId: 'c:1' })).toBe(false);
    const hunk = nextDocVersionRestoreState(idle, { kind: 'start', target: { kind: 'hunk', hunkId: 'c:1' } });
    expect(isRestoring(hunk, { kind: 'hunk', hunkId: 'c:1' })).toBe(true);
    expect(isRestoring(hunk, { kind: 'hunk', hunkId: 'c:2' })).toBe(false);
    expect(isRestoring(hunk, { kind: 'version' })).toBe(false);
    expect(isRestoring(idle, { kind: 'version' })).toBe(false);
  });

  it('[ui:doc-version-rules] which buttons show: restore the version, a passage and load more', () => {
    const idle: DocVersionRestoreState = { kind: 'idle' };
    const busy: DocVersionRestoreState = { kind: 'restoring', target: { kind: 'version' } };
    const old = entry('a', '2026-10-27T10:00:00-03:00');
    expect(canRestoreVersion({ entry: old, readOnly: false, restore: idle })).toBe(true);
    expect(canRestoreVersion({ entry: entry('b', '2026-10-27T10:00:00-03:00', true), readOnly: false, restore: idle })).toBe(false);
    expect(canRestoreVersion({ entry: old, readOnly: true, restore: idle })).toBe(false);
    expect(canRestoreVersion({ entry: old, readOnly: false, restore: busy })).toBe(false);
    expect(canRestoreVersion({ entry: old, readOnly: false, restore: { kind: 'refused', reason: 'too_big' } })).toBe(true);

    const [passage] = CURRENT_HUNKS;
    if (passage === undefined) throw new Error('no hunk');
    expect(canRestoreHunk({ compare: 'current', hunk: passage, readOnly: false, restore: idle })).toBe(true);
    expect(canRestoreHunk({ compare: 'previous', hunk: passage, readOnly: false, restore: idle })).toBe(false);
    expect(canRestoreHunk({ compare: 'current', hunk: { ...passage, id: 'p:1' }, readOnly: false, restore: idle })).toBe(false);
    expect(canRestoreHunk({ compare: 'current', hunk: passage, readOnly: true, restore: idle })).toBe(false);
    expect(canRestoreHunk({ compare: 'current', hunk: passage, readOnly: false, restore: busy })).toBe(false);

    expect(showLoadMore({ hasMore: true, loadingMore: false })).toBe(true);
    expect(showLoadMore({ hasMore: true, loadingMore: true })).toBe(false);
    expect(showLoadMore({ hasMore: false, loadingMore: false })).toBe(false);
  });
});
