import { DocId, FolderId, ListId, SpaceId, UNDO_REASONS, type UndoContainer, type UndoDoc, type UndoReason } from '@physalis/contracts';
import { forceLocale } from '@physalis/i18n/testing';
import { describe, expect, it } from 'vitest';

forceLocale('en');
const { connectionRefusalText } = await import('./connections');
const undo = await import('./undo');

const ID = '0b7a3f1e-3c1d-4f7a-9a52-1c2d3e4f5a6b';
const doc = (reason: UndoDoc['reason'], effect: UndoDoc['effect'], hunks?: number): UndoDoc => ({
  docId: DocId.parse(ID),
  ref: 'DOC-1',
  title: 'Notes',
  effect,
  reason,
  ...(hunks === undefined ? {} : { detail: { kind: 'doc_text', hunks } }),
});

describe('[i18n:connections-en] the presenters of connections and undo in English', () => {
  it('[i18n:connections-en] the refusals of the connection dialog', () => {
    expect(connectionRefusalText('invalid')).toContain('The API rejected the data');
    expect(connectionRefusalText('place-missing')).toBe('One of the chosen places no longer exists. Choose again.');
  });

  it('[i18n:connections-en] every reason has a sentence in English', () => {
    const phrases = UNDO_REASONS.map((reason: UndoReason) => undo.undoPhrase(reason));
    expect(phrases.filter((phrase) => /[À-ú]/.test(phrase))).toEqual([]);
    expect(undo.undoPhrase('created_by_session')).toBe('Created in this period.');
    expect(undo.UNDO_DOC_TEXT_SOON).toBe("The docs' text goes back in a moment: check each doc's history.");
  });

  it('[i18n:connections-en] the docs, with 0, 1 and 2 passages', () => {
    expect([0, 1, 2].map((hunks) => undo.undoDocPhrase(doc('doc_text_by_session', 'restore', hunks)))).toEqual([
      'The text goes back to how it was before the period (0 passages).',
      'The text goes back to how it was before the period (1 passage).',
      'The text goes back to how it was before the period (2 passages).',
    ]);
    expect([0, 1, 2].map((hunks) => undo.undoDocPhrase(doc('doc_text_changed_after', 'preserve', hunks)))).toEqual([
      '0 passages changed after the period stay as they are.',
      '1 passage changed after the period stays as it is.',
      '2 passages changed after the period stay as they are.',
    ]);
    expect(undo.undoDocPhrase(doc('created_by_session', 'archive'))).toBe('Created in this period: will be archived, with its text.');
    expect(undo.undoDocPhrase(doc('restored_by_session', 'delete'))).toBe('Restored in this period: goes back to Trash.');
    expect(undo.undoDocPhrase(doc('changed_after_session', 'preserve'))).toBe('Stays as is: changed after the period.');
    expect(undo.undoDocPhrase(doc('deleted_after_session', 'preserve'))).toBe('Stays in Trash: it was deleted after the period.');
    expect(undo.undoDocPhrase(doc('doc_gone', 'preserve'))).toBe('Left out: it was deleted permanently.');
    expect(undo.undoDocPhrase(doc('restored_by_session', 'archive'))).toBe(undo.undoPhrase('restored_by_session'));
    expect(undo.undoDocPhrase(doc('doc_gone', 'restore'))).toBe(undo.undoPhrase('doc_gone'));
  });

  it('[i18n:connections-en] containers, links, reminders, rules and names', () => {
    const empty = { name: 'x', effect: 'archive', reason: 'created_by_session' } as const;
    const containers: UndoContainer[] = [
      { ...empty, kind: 'space', id: SpaceId.parse(ID) },
      { ...empty, kind: 'folder', id: FolderId.parse(ID) },
      { ...empty, kind: 'list', id: ListId.parse(ID) },
    ];
    expect(containers.map(undo.undoContainerPhrase)).toEqual(containers.map(() => 'Created in this period and empty after undoing.'));
    expect(undo.undoDetailPhrase({ kind: 'link', relation: 'blocks', otherRef: 'TASK-2' })).toBe('Blocks TASK-2');
    expect(undo.undoDetailPhrase({ kind: 'link', relation: 'blocked_by', otherRef: null })).toBe("Blocked by a task you can't see");
    expect(undo.undoDetailPhrase({ kind: 'link', relation: 'related', otherRef: 'TASK-3' })).toBe('Related to TASK-3');
    expect(undo.undoDetailPhrase({ kind: 'reminder', trigger: { kind: 'before_due', daysBefore: 1, time: '09:00' } })).toMatch(/^Reminder: /);
    expect(undo.undoDetailPhrase({ kind: 'recurrence', before: null })).toBe("The task didn't repeat before");
    expect(undo.undoDetailPhrase({ kind: 'recurrence', before: { rule: { kind: 'daily' }, from: 'due' } })).toMatch(/^Previous rule: /);
    expect(undo.undoDetailPhrase({ kind: 'rename', from: 'a', to: 'b' })).toBe('Before: "a". Now: "b".');
    expect(undo.undoRenamePhrase({ kind: 'space', id: SpaceId.parse(ID), ref: null, effect: 'preserve', reason: 'changed_after_session', detail: { kind: 'rename', from: 'a', to: 'b' } })).toBe(
      'The name changed after the period, so it stays as is.',
    );
    expect(undo.undoRenamePhrase({ kind: 'space', id: SpaceId.parse(ID), ref: null, effect: 'restore', reason: 'renamed_by_session', detail: { kind: 'rename', from: 'a', to: 'b' } })).toBe(
      undo.undoPhrase('renamed_by_session'),
    );
  });

  it('[i18n:connections-en] moved items', () => {
    const phrase = undo.undoMovePhrase;
    expect(phrase({ kind: 'space', effect: 'restore', reason: 'changed_by_session' })).toBe('Goes back to its previous position among the spaces.');
    expect(phrase({ kind: 'folder', effect: 'restore', reason: 'changed_by_session' })).toBe("Goes back to where it was, with what's inside.");
    expect(phrase({ kind: 'list', effect: 'restore', reason: 'changed_by_session' })).toBe('Goes back to where it was.');
    expect(phrase({ kind: 'list', effect: 'preserve', reason: 'changed_after_session' })).toBe('Moved after the period, so it stays where it is.');
    expect(phrase({ kind: 'folder', effect: 'conflict', reason: 'would_cycle' })).toBe('Going back would put the folder inside itself, so it stays where it is.');
    expect(undo.undoMoveNote({ effect: 'conflict', detail: { kind: 'move', from: ['A'], to: ['B'] } })).toBe("It's in B");
    expect(undo.undoMoveNote({ effect: 'restore', detail: { kind: 'move', from: null, to: null } })).toBe('The order goes back to how it was');
    expect(undo.undoMoveNote({ effect: 'restore', detail: { kind: 'move', from: ['A'], to: null } })).toBe('The order goes back to how it was');
    expect(undo.undoMoveNote({ effect: 'restore', detail: { kind: 'move', from: ['A'], to: ['A'] } })).toBe('The order goes back to how it was');
    expect(undo.undoMoveNote({ effect: 'restore', detail: { kind: 'move', from: ['A'], to: ['B'] } })).toContain('B');
    expect(undo.undoMoveNote({ effect: 'conflict', detail: { kind: 'move', from: ['A'], to: null } })).toBeNull();
    expect(undo.undoMoveNote({ effect: 'preserve', detail: { kind: 'move', from: ['A'], to: ['B'] } })).toBeNull();
  });
});
