import { describe, expect, it } from 'vitest';

import type { ItemReferenceRow, ReferenceOrigin } from '#lib/domain';

import {
  docReferenceSections,
  hasMentionOnlyRows,
  isAlreadyLinked,
  isMentionOnly,
  originMarks,
  referenceBody,
  referencesButton,
  showMoreLabel,
  showTaskDocsSection,
  unlinkIdOf,
  unlinkLabel,
} from './references';

function row(ref: string, origins: ReferenceOrigin[], extra: Partial<ItemReferenceRow> = {}): ItemReferenceRow {
  return { kind: ref.startsWith('DOC-') ? 'doc' : 'task', ref, title: ref, location: 'Space', origins, linkId: origins.includes('linked') ? `link-${ref}` : null, ...extra };
}

describe('[ui:task-docs-section] the marks of origin', () => {
  it('lists the marks in the order of the contract, whatever the order they come in', () => {
    expect(originMarks(['mentioned_by', 'linked', 'mentions']).map((mark) => mark.label)).toEqual(['Linked', 'Mentioned here', 'Mentions this task']);
  });

  it('shows only the origins the row has', () => {
    expect(originMarks(['mentions']).map((mark) => mark.label)).toEqual(['Mentioned here']);
  });
});

describe('[ui:task-docs-section] the hint and the removal', () => {
  it('marks as only a mention the rows without linked', () => {
    expect(isMentionOnly(row('DOC-1', ['mentions']))).toBe(true);
    expect(isMentionOnly(row('DOC-2', ['mentioned_by']))).toBe(true);
    expect(isMentionOnly(row('DOC-3', ['linked', 'mentions']))).toBe(false);
  });

  it('writes the note once when some row is only a mention', () => {
    expect(hasMentionOnlyRows([row('DOC-1', ['linked']), row('DOC-2', ['mentions'])])).toBe(true);
    expect(hasMentionOnlyRows([row('DOC-1', ['linked'])])).toBe(false);
    expect(hasMentionOnlyRows([])).toBe(false);
  });

  it('gives the link id only to a linked row, and only when the screen can write', () => {
    expect(unlinkIdOf(row('DOC-1', ['linked', 'mentions']), true)).toBe('link-DOC-1');
    expect(unlinkIdOf(row('DOC-1', ['linked']), false)).toBeNull();
    expect(unlinkIdOf(row('DOC-2', ['mentions']), true)).toBeNull();
    expect(unlinkIdOf({ origins: ['linked'], linkId: null }, true)).toBeNull();
  });

  it('names the button after the ref', () => {
    expect(unlinkLabel('DOC-5')).toBe('Unlink DOC-5');
  });
});

describe('[ui:task-docs-section] the states and "Show more"', () => {
  it('picks what the body shows', () => {
    expect(referenceBody('loading', 0)).toBe('loading');
    expect(referenceBody('loading', 3)).toBe('loading');
    expect(referenceBody('error', 3)).toBe('error');
    expect(referenceBody('ready', 0)).toBe('empty');
    expect(referenceBody('ready', 2)).toBe('list');
  });

  it('shows the section with items, with a state that is not ready, or with a way to link', () => {
    expect(showTaskDocsSection(undefined)).toBe(false);
    expect(showTaskDocsSection({ state: 'ready', itemCount: 0, canLink: false })).toBe(false);
    expect(showTaskDocsSection({ state: 'ready', itemCount: 1, canLink: false })).toBe(true);
    expect(showTaskDocsSection({ state: 'loading', itemCount: 0, canLink: false })).toBe(true);
    expect(showTaskDocsSection({ state: 'error', itemCount: 0, canLink: false })).toBe(true);
    expect(showTaskDocsSection({ state: 'ready', itemCount: 0, canLink: true })).toBe(true);
  });

  it('changes the label of "Show more" while the next page loads', () => {
    expect(showMoreLabel(false)).toBe('Show more');
    expect(showMoreLabel(true)).toBe('Loading…');
  });

  it('knows which docs are already linked', () => {
    expect(isAlreadyLinked('DOC-1', ['DOC-1', 'DOC-2'])).toBe(true);
    expect(isAlreadyLinked('DOC-3', ['DOC-1'])).toBe(false);
  });
});

describe('[ui:doc-references-panel] the three sections', () => {
  const rows = [
    row('TASK-1', ['linked', 'mentions', 'mentioned_by']),
    row('TASK-2', ['mentioned_by']),
    row('DOC-5', ['mentioned_by']),
    row('DOC-6', ['mentions']),
    row('TASK-3', ['mentions']),
    row('DOC-7', ['linked']),
  ];

  it('puts a row with more than one origin in each section it belongs to', () => {
    const sections = docReferenceSections(rows);
    expect(sections.linkedTasks.map((item) => item.ref)).toEqual(['TASK-1']);
    expect(sections.mentionedIn.map((item) => item.ref)).toEqual(['TASK-1', 'TASK-2', 'DOC-5']);
    expect(sections.cited.map((item) => item.ref)).toEqual(['TASK-1', 'DOC-6', 'TASK-3']);
  });

  it('leaves the sections empty with no rows', () => {
    expect(docReferenceSections([])).toEqual({ linkedTasks: [], mentionedIn: [], cited: [] });
  });

  it('shows the count on the button only above zero, and no button without the group', () => {
    expect(referencesButton(undefined)).toBeNull();
    expect(referencesButton({ total: 0 })).toEqual({ label: 'References', count: null });
    expect(referencesButton({ total: 4 })).toEqual({ label: 'References', count: 4 });
  });
});
