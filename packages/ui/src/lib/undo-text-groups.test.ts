import { describe, expect, it } from 'vitest';

import type { UndoEffect, UndoImportItem } from '#lib/domain';
import { UNDO_GROUP_ORDER, undoGroupOf } from './undo-groups';

const item = (overrides: Partial<UndoImportItem> & { effect: UndoEffect }): UndoImportItem => ({ ref: 'DOC-1', title: 'Script', detail: 'Sentence.', kind: 'doc', ...overrides });

describe('[ui:undo-text-groups] the text of docs in the undo preview', () => {
  it('[ui:undo-text-groups] the text that goes back and the passages that stay have their own groups', () => {
    expect(undoGroupOf(item({ variant: 'text', effect: 'restore' }))).toBe('doc-text-restore');
    expect(undoGroupOf(item({ variant: 'text', effect: 'preserve' }))).toBe('doc-text-preserve');
  });

  it('[ui:undo-text-groups] the text rows never fall in the groups of the created docs, of the lifecycle or of the text kept with no version', () => {
    expect(undoGroupOf(item({ effect: 'preserve' }))).toBe('doc-preserve');
    expect(undoGroupOf(item({ variant: 'lifecycle', effect: 'restore' }))).toBe('doc-lifecycle-undo');
    expect(undoGroupOf(item({ effect: 'archive' }))).toBe('doc-archive');
  });

  it('[ui:undo-text-groups] the text groups come right after the doc lifecycle groups', () => {
    const lifecycle = UNDO_GROUP_ORDER.indexOf('doc-lifecycle-preserve');
    expect(UNDO_GROUP_ORDER.slice(lifecycle + 1, lifecycle + 3)).toEqual(['doc-text-restore', 'doc-text-preserve']);
  });

  it('[ui:undo-text-groups] a doc with its lifecycle and its text undone spreads over the lifecycle and the text groups', () => {
    const rows = [item({ variant: 'lifecycle', effect: 'restore' }), item({ variant: 'text', effect: 'restore' }), item({ variant: 'text', effect: 'preserve' })];
    expect(rows.map(undoGroupOf)).toEqual(['doc-lifecycle-undo', 'doc-text-restore', 'doc-text-preserve']);
  });
});
