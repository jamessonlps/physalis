import { forceLocale } from '@physalis/i18n/testing';
import { describe, expect, it } from 'vitest';

forceLocale('en');
const { m } = await import('@physalis/i18n');
const search = await import('#lib/search');
const trash = await import('#lib/trash');
const { PLAN_KIND_LABEL, PLAN_OPERATION_LABEL, PLAN_STATE_LABEL } = await import('#lib/model/plans');

describe('[i18n:support-screens-en] the support screens in English', () => {
  it('[i18n:support-screens-en] search: type filter, meaning warnings and the layer badge', () => {
    expect(search.SEARCH_KIND_LABEL).toEqual({ all: 'Tasks and docs', task: 'Tasks only', doc: 'Docs only' });
    expect(search.SEARCH_KIND_PREFIX).toBe('Type:');
    expect(search.SEARCH_LAYER_LABEL).toBe('By meaning');
    expect(search.SEARCH_LAYER_HINT).toBe('Found by the meaning of the text, without the search words.');
    expect(search.SEARCH_DEGRADED_TITLE).toBe('Search by meaning is unavailable');
    expect(search.DOCS_WITHOUT_STATUS_EMPTY).toBe('Docs have no status. Clear the status filter to see docs.');
  });

  it('[i18n:support-screens-en] search: result count for 0, 1 and 2 results, with and without the "Showing" prefix', () => {
    expect(m.search.resultsFor({ count: 0, showing: false })).toBe('0 results for');
    expect(m.search.resultsFor({ count: 1, showing: false })).toBe('1 result for');
    expect(m.search.resultsFor({ count: 2, showing: true })).toBe('Showing 2 results for');
    expect(m.search.listsMore({ first: 'Home', count: 2 })).toBe('Home and 2 more');
  });

  it('[i18n:support-screens-en] notifications: unread count and the recovered reminders in the singular and the plural', () => {
    expect(m.notifications.unreadCount({ count: 0 })).toBe('0 unread');
    expect(m.notifications.recoveredTitle({ count: 1 })).toBe('1 reminder was recovered after the laptop woke up');
    expect(m.notifications.recoveredTitle({ count: 2 })).toBe('2 reminders were recovered after the laptop woke up');
    expect(m.notifications.recoveredBody({ count: 1 })).toContain('it was due to alert');
    expect(m.notifications.recoveredBody({ count: 2 })).toContain('they were due to alert');
    expect(m.notifications.recoveredSameDay({ time: '2:30 PM' })).toBe('Recovered: was due at 2:30 PM');
    expect(m.notifications.sentAt({ when: '5 min ago' })).toBe('Reminder sent 5 min ago');
  });

  it('[i18n:support-screens-en] trash: subtasks that go along, the deletion texts and the countdown', () => {
    expect(trash.subtasksGoAlongText(0)).toBe('');
    expect(trash.subtasksGoAlongText(1)).toBe('Its subtask goes with it.');
    expect(trash.subtasksGoAlongText(3)).toBe('Its 3 subtasks go with it.');
    expect(trash.deleteTaskDescription(0)).toBe('You can restore it for 30 days.');
    expect(trash.deleteTaskDescription(2)).toBe('You can restore it for 30 days. Its 2 subtasks go with it.');
    expect(trash.purgeTaskDescription(0)).toBe("This can't be undone.");
    expect(trash.purgeTaskDescription(1)).toBe("This can't be undone. The subtask will be deleted too.");
    expect(trash.purgeTaskDescription(2)).toBe("This can't be undone. The 2 subtasks will be deleted too.");
    expect(trash.trashCountdownText(0)).toBe('Permanent deletion today');
    expect(trash.trashCountdownText(1)).toBe('Permanent deletion tomorrow');
    expect(trash.trashCountdownText(12)).toBe('Permanent deletion in 12 days');
    expect(trash.TRASH_DOC_ARCHIVED_TEXT).toBe('Returns to Archived when restored');
    expect(trash.TRASH_EMPTY_TITLE).toBe('Trash is empty');
  });

  it('[i18n:support-screens-en] trash: who deleted the item, in the same sentence for a task and a doc', () => {
    const deletedAt = new Date(2026, 10, 21, 12).toISOString();
    expect(trash.trashedByText({ name: 'Ana', isCurrentUser: true }, deletedAt)).toBe('Deleted by you on Nov 21, 2026');
    expect(trash.trashedByText({ name: 'Claude Code', isCurrentUser: false }, deletedAt, 'doc')).toBe('Deleted by Claude Code on Nov 21, 2026');
  });

  it('[i18n:support-screens-en] plans: kinds, states and operations, and the one-word operation counts', () => {
    expect(PLAN_KIND_LABEL).toEqual({ move: 'Move tasks', archive: 'Archive tasks', 'bulk-update': 'Bulk update' });
    expect(PLAN_STATE_LABEL.conflict).toBe('Revision conflict');
    expect(PLAN_OPERATION_LABEL.update).toBe('Update');
    expect(m.approvals.operationsCount({ count: 0 })).toBe('0 operations');
    expect(m.approvals.operationsCount({ count: 1 })).toBe('1 operation');
    expect(m.approvals.tasksCount({ count: 2 })).toBe('2 tasks');
    expect(m.approvals.changedFieldsCount({ count: 1 })).toBe('1 changed field');
    expect(m.approvals.conflictsCount({ count: 2 })).toBe('2 conflicts');
  });

  it('[i18n:support-screens-en] plans: the sentence of an outcome changes its structure in English', () => {
    expect(m.approvals.appliedText({ who: 'You', when: null, outcome: 'All operations were applied.' })).toBe('You approved it. All operations were applied.');
    expect(m.approvals.appliedText({ who: 'Ana', when: 'Dec 10, 2026', outcome: 'x' })).toBe('Ana approved it on Dec 10, 2026. x');
    expect(m.approvals.appliedOutcome({ operations: 1, tasks: 1, spawned: 0 })).toBe('1 operation applied on 1 task.');
    expect(m.approvals.appliedOutcome({ operations: 2, tasks: 2, spawned: 1 })).toBe('2 operations applied on 2 tasks. 1 next occurrence created.');
    expect(m.approvals.conflictRevision({ from: 3, to: 4 })).toBe('the task went from revision 3 to 4.');
  });

  it('[i18n:support-screens-en] imports: the partial retry title and the source badge texts', () => {
    expect(m.imports.partialRetryTitle({ imported: 2, failed: 1 })).toBe('2 imported, 1 still failing');
    expect(m.imports.notesNotImported({ count: 1 })).toBe("1 note wasn't imported");
    expect(m.imports.notesNotImported({ count: 2 })).toBe("2 notes weren't imported");
    expect(m.imports.noteLocation({ kind: 'doc', location: 'Work › Docs' })).toBe('Doc in Work › Docs');
    expect(m.imports.vaultImported({ vault: 'Notes', date: 'Dec 10, 2026' })).toBe('Obsidian, vault Notes, imported on Dec 10, 2026');
  });
});
