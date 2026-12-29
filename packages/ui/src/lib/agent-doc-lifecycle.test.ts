import { describe, expect, it } from 'vitest';

import { docActionBadgeText, docActionGoneText, docActionText, taskEditStateText, taskEditUndoLabel } from '#lib/chat';
import { UNDO_GROUP_ORDER, undoGroupOf } from '#lib/undo-groups';

describe('[ui:agent-doc-lifecycle-texts] the doc lifecycle texts of the agents', () => {
  it('[ui:agent-doc-lifecycle-texts] the chat card: what was done, done or undone, and the doc deleted for good', () => {
    expect(docActionText('archive')).toBe('Archived');
    expect(docActionText('delete')).toBe('Moved to Trash');
    expect(docActionText('restore')).toBe('Restored from Archived');
    expect(docActionText('restore_from_trash')).toBe('Restored from Trash');
    expect(docActionBadgeText()).toBe('Done by Brain');
    expect(taskEditStateText('applied')).toBeNull();
    expect(taskEditStateText('undone')).toBe('Undone');
    expect(taskEditUndoLabel(false)).toBe('Undo');
    expect(docActionGoneText()).toBe('This doc was permanently deleted.');
  });

  it('[ui:agent-doc-lifecycle-texts] the session undo preview puts the doc lifecycle rows in their own groups, after the docs', () => {
    expect(UNDO_GROUP_ORDER.indexOf('doc-lifecycle-undo')).toBe(UNDO_GROUP_ORDER.indexOf('doc-preserve') + 1);
    const row = (effect: 'restore' | 'archive' | 'delete' | 'preserve') => ({ kind: 'doc' as const, variant: 'lifecycle' as const, ref: 'DOC-4', title: 'Minutes', effect, detail: '' });
    expect(undoGroupOf(row('restore'))).toBe('doc-lifecycle-undo');
    expect(undoGroupOf(row('archive'))).toBe('doc-lifecycle-undo');
    expect(undoGroupOf(row('delete'))).toBe('doc-lifecycle-undo');
    expect(undoGroupOf(row('preserve'))).toBe('doc-lifecycle-preserve');
    expect(undoGroupOf({ kind: 'doc', ref: 'DOC-5', title: 'New', effect: 'archive', detail: '' })).toBe('doc-archive');
  });
});
