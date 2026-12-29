import { describe, expect, it } from 'vitest';

import { actionText, writesSummary } from '#lib/agent-session-texts';
import { UNDO_GROUP_ORDER, undoGroupOf } from '#lib/undo-groups';

const NONE = { created: 0, updated: 0, commented: 0, renamed: 0, archived: 0, trashed: 0, restored: 0, moved: 0 };

describe('[ui:agent-moves-texts] the structure moves of the agents', () => {
  it('[ui:agent-moves-texts] the verb of each write, the moved ones too, and the summary with the moves', () => {
    expect(actionText({ action: 'moved', kind: 'folder' })).toBe('Moved the folder');
    expect(actionText({ action: 'moved', kind: 'list' })).toBe('Moved the list');
    expect(actionText({ action: 'moved', kind: 'doc' })).toBe('Moved the doc');
    expect(actionText({ action: 'moved', kind: 'space' })).toBe('Reordered the space');
    expect(actionText({ action: 'created', kind: 'task' })).toBe('Created the task');
    expect(actionText({ action: 'renamed', kind: 'list' })).toBe('Renamed the list');
    expect(actionText({ action: 'archived', kind: 'doc' })).toBe('Archived the doc');
    expect(actionText({ action: 'trashed', kind: 'doc' })).toBe('Moved the doc to Trash');
    expect(actionText({ action: 'restored', kind: 'doc' })).toBe('Restored the doc');
    expect(actionText({ action: 'commented', kind: 'task' })).toBe('Commented');
    expect(actionText({ action: 'updated', kind: 'task' })).toBe('Changed');
    expect(writesSummary({ ...NONE, created: 2, moved: 4 })).toBe('2 items created, 0 changes, and 4 moves');
    expect(writesSummary({ ...NONE, moved: 1 })).toBe('0 items created, 0 changes, and 1 move');
    expect(writesSummary({ created: 1, updated: 1, commented: 1, renamed: 1, archived: 1, trashed: 1, restored: 1, moved: 0 })).toBe(
      '1 item created, 1 change, 1 comment, 1 rename, 1 doc archived, 1 doc in Trash, and 1 doc restored',
    );
  });

  it('[ui:agent-moves-texts] the undo groups of the moves: what goes back, and what moved after or no longer fits, after the renames', () => {
    expect(UNDO_GROUP_ORDER.slice(-2)).toEqual(['move-restore', 'move-preserve']);
    const row = { variant: 'move', kind: 'folder', ref: 'f', title: 'Construction', detail: '' } as const;
    expect(undoGroupOf({ ...row, effect: 'restore' })).toBe('move-restore');
    expect(undoGroupOf({ ...row, effect: 'preserve' })).toBe('move-preserve');
    expect(undoGroupOf({ ...row, effect: 'conflict' })).toBe('move-preserve');
    expect(undoGroupOf({ ...row, kind: 'doc', effect: 'restore' })).toBe('move-restore');
  });
});
