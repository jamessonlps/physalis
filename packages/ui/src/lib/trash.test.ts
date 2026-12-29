import { describe, expect, it } from 'vitest';

import {
  deleteTaskDescription,
  isTrashExpiringSoon,
  purgeTaskDescription,
  subtasksGoAlongText,
  trashCountdownText,
  trashedByText,
} from './trash';

describe('[ui:trash-texts] texts and rules of the "Trash"', () => {
  it('the countdown shows days, "tomorrow" and "today"', () => {
    expect(trashCountdownText(30)).toBe('Permanent deletion in 30 days');
    expect(trashCountdownText(2)).toBe('Permanent deletion in 2 days');
    expect(trashCountdownText(1)).toBe('Permanent deletion tomorrow');
    expect(trashCountdownText(0)).toBe('Permanent deletion today');
  });

  it('a countdown past zero counts as "today"', () => {
    expect(trashCountdownText(-3)).toBe('Permanent deletion today');
  });

  it('highlights the countdown only from two days or fewer', () => {
    expect(isTrashExpiringSoon(3)).toBe(false);
    expect(isTrashExpiringSoon(2)).toBe(true);
    expect(isTrashExpiringSoon(0)).toBe(true);
  });

  it('subtasks go along in the singular and the plural, and disappear when there are none', () => {
    expect(subtasksGoAlongText(0)).toBe('');
    expect(subtasksGoAlongText(1)).toBe('Its subtask goes with it.');
    expect(subtasksGoAlongText(3)).toBe('Its 3 subtasks go with it.');
  });

  it('the delete dialog text mentions the subtasks only when they exist', () => {
    expect(deleteTaskDescription(0)).toBe('You can restore it for 30 days.');
    expect(deleteTaskDescription(1)).toBe('You can restore it for 30 days. Its subtask goes with it.');
    expect(deleteTaskDescription(3)).toBe('You can restore it for 30 days. Its 3 subtasks go with it.');
  });

  it('the permanent deletion text says it cannot be undone and mentions the subtasks only when they exist', () => {
    expect(purgeTaskDescription(0)).toBe("This can't be undone.");
    expect(purgeTaskDescription(1)).toBe("This can't be undone. The subtask will be deleted too.");
    expect(purgeTaskDescription(3)).toBe("This can't be undone. The 3 subtasks will be deleted too.");
  });

  it('"Deleted by" says "you" for the person using the app and the name for everyone else', () => {
    const deletedAt = '2026-11-21T12:00:00-03:00';
    expect(trashedByText({ name: 'John', isCurrentUser: true }, deletedAt)).toBe('Deleted by you on Nov 21, 2026');
    expect(trashedByText({ name: 'Claude Code' }, deletedAt)).toBe('Deleted by Claude Code on Nov 21, 2026');
  });
});
