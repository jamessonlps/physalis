import { describe, expect, it } from 'vitest';

import {
  DELETE_DOC_CONFIRM_LABEL,
  DELETE_DOC_TITLE,
  DOC_ARCHIVE_LABEL,
  DOC_ARCHIVED_TOAST,
  DOC_DELETE_LABEL,
  DOC_TRASHED_TOAST,
  DOC_UNAVAILABLE_ARCHIVED_LINK,
  DOC_UNAVAILABLE_TITLE,
  DOC_UNAVAILABLE_TRASH_LINK,
  deleteDocDescription,
  docActionsLabel,
  docUnavailableDescription,
} from './doc-lifecycle';
import {
  PURGE_DOC_DESCRIPTION,
  TRASH_DESCRIPTION,
  TRASH_DOC_ARCHIVED_TEXT,
  TRASH_EMPTY_DESCRIPTION,
  TRASH_EMPTY_TITLE,
  trashItemKey,
  trashedByText,
} from './trash';

const you = { name: 'John', isCurrentUser: true };
const agent = { name: 'Claude Code', isCurrentUser: false };

describe('[ui:doc-archive-trash-texts] texts of archiving and deleting a doc', () => {
  it('[ui:doc-archive-trash-texts] the menu is "More actions for DOC-n", with "Archive" and "Delete"', () => {
    expect(docActionsLabel('DOC-12')).toBe('More actions for DOC-12');
    expect([DOC_ARCHIVE_LABEL, DOC_DELETE_LABEL]).toEqual(['Archive', 'Delete']);
  });

  it('[ui:doc-archive-trash-texts] the confirmation asks "Delete this doc?" and says it goes to the Trash and leaves after 30 days', () => {
    expect(DELETE_DOC_TITLE).toBe('Delete this doc?');
    expect(DELETE_DOC_CONFIRM_LABEL).toBe('Delete');
    expect(deleteDocDescription()).toBe('The doc goes to Trash and disappears after 30 days. Until then, you can restore it.');
    expect([DOC_ARCHIVED_TOAST, DOC_TRASHED_TOAST]).toEqual(['Doc archived', 'Doc moved to Trash']);
  });

  it('[ui:doc-archive-trash-texts] the doc row of the Trash says who deleted it, and the one that was archived comes back archived', () => {
    expect(trashedByText(you, '2026-11-27T10:00:00-03:00', 'doc')).toBe('Deleted by you on Nov 27, 2026');
    expect(trashedByText(agent, '2026-11-27T10:00:00-03:00', 'doc')).toBe('Deleted by Claude Code on Nov 27, 2026');
    expect(trashedByText(you, '2026-11-27T10:00:00-03:00')).toBe('Deleted by you on Nov 27, 2026');
    expect(TRASH_DOC_ARCHIVED_TEXT).toBe('Returns to Archived when restored');
    expect(PURGE_DOC_DESCRIPTION).toBe("This can't be undone. The doc and its text will be deleted.");
  });

  it('[ui:doc-archive-trash-texts] the Trash header and the empty state talk about items, tasks and docs', () => {
    expect(TRASH_DESCRIPTION).toBe(
      "Deleted tasks and docs stay here for 30 days, then they're deleted permanently. Restoring puts an item back where it came from.",
    );
    expect(TRASH_EMPTY_TITLE).toBe('Trash is empty');
    expect(TRASH_EMPTY_DESCRIPTION).toBe('Items you delete stay here for 30 days, and you can restore them.');
  });

  it('[ui:doc-archive-trash-texts] the unavailable doc says it may be archived or in the Trash, with the links to both', () => {
    expect(DOC_UNAVAILABLE_TITLE).toBe("This doc isn't available");
    expect(docUnavailableDescription('DOC-9')).toBe('Doc DOC-9 may have been archived or moved to Trash. Look in Archived or in Trash.');
    expect(docUnavailableDescription()).toBe('This doc may have been archived or moved to Trash. Look in Archived or in Trash.');
    expect([DOC_UNAVAILABLE_ARCHIVED_LINK, DOC_UNAVAILABLE_TRASH_LINK]).toEqual(['Open Archived', 'Open Trash']);
  });

  it('[ui:doc-archive-trash-texts] the row key is the task id or the doc ref', () => {
    const deletedBy = { id: 'a-1', name: 'John', kind: 'human' as const, isCurrentUser: true };
    expect(trashItemKey({ kind: 'doc', id: 'DOC-3', title: 'Doc', location: 'Space', deletedAt: '2026-11-27T10:00:00Z', deletedBy, daysLeft: 30, archived: false })).toBe('DOC-3');
  });
});
