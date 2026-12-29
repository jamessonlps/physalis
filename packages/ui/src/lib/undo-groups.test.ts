import { describe, expect, it } from 'vitest';

import type { UndoEffect, UndoImportItem } from '#lib/domain';
import { UNDO_GROUP_ORDER, undoGroupOf } from './undo-groups';

const item = (overrides: Partial<UndoImportItem> & { effect: UndoEffect }): UndoImportItem => ({ ref: 'TASK-1', title: 'Title', detail: 'Sentence.', ...overrides });

describe('the groups of the undo preview', () => {
  it('a task goes to the group of its effect, and the rows of the same task with other details stay in the same group', () => {
    expect(undoGroupOf(item({ effect: 'archive' }))).toBe('task-archive');
    expect(undoGroupOf(item({ effect: 'restore', kind: 'task', note: 'Blocks TASK-7' }))).toBe('task-restore');
    expect(undoGroupOf(item({ effect: 'preserve' }))).toBe('task-preserve');
    expect(undoGroupOf(item({ effect: 'conflict' }))).toBe('task-conflict');
  });

  it('[ui:undo-groups-past-reminder] the reminder that already passed has a group of its own, apart from "changed by you afterwards"', () => {
    expect(undoGroupOf(item({ effect: 'preserve', variant: 'reminder-past' }))).toBe('task-reminder-past');
    expect(undoGroupOf(item({ effect: 'preserve' }))).not.toBe('task-reminder-past');
    expect(undoGroupOf(item({ effect: 'restore', variant: 'reminder-past' }))).toBe('task-reminder-past');
  });

  it('[ui:undo-groups-rename] the renamed space, folder, list and doc have their own groups by effect, and never fall in the groups of the created ones', () => {
    for (const kind of ['space', 'folder', 'list', 'doc'] as const) {
      expect(undoGroupOf(item({ kind, variant: 'rename', effect: 'restore' })), kind).toBe('rename-restore');
      expect(undoGroupOf(item({ kind, variant: 'rename', effect: 'preserve' })), kind).toBe('rename-preserve');
    }
    expect(undoGroupOf(item({ kind: 'doc', effect: 'archive' }))).toBe('doc-archive');
    expect(undoGroupOf(item({ kind: 'doc', effect: 'preserve' }))).toBe('doc-preserve');
    expect(undoGroupOf(item({ kind: 'list', effect: 'archive' }))).toBe('container-archive');
    expect(undoGroupOf(item({ kind: 'space', effect: 'preserve' }))).toBe('container-preserve');
    expect(undoGroupOf(item({ kind: 'folder', effect: 'preserve' }))).toBe('container-preserve');
  });

  it('the session comments have their group, and an effect no group knows (a task cannot be deleted) has none', () => {
    expect(undoGroupOf(item({ kind: 'comment', effect: 'delete' }))).toBe('comment');
    expect(undoGroupOf(item({ effect: 'delete' }))).toBeNull();
  });

  it('the groups come in the order the preview shows them: the tasks, the reminders that passed, the comments, the docs, the containers, the renames and the moves', () => {
    expect(UNDO_GROUP_ORDER).toEqual([
      'task-archive',
      'task-restore',
      'task-preserve',
      'task-reminder-past',
      'task-conflict',
      'comment',
      'doc-archive',
      'doc-preserve',
      'doc-lifecycle-undo',
      'doc-lifecycle-preserve',
      'doc-text-restore',
      'doc-text-preserve',
      'container-archive',
      'container-preserve',
      'rename-restore',
      'rename-preserve',
      'move-restore',
      'move-preserve',
    ]);
  });
});
