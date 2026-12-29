import { describe, expect, it } from 'vitest';
import { joinListPath } from './list-path.ts';

describe('[core:find-tasks-path] the path of a list by names', () => {
  it('[core:find-tasks-path] joins space, folder and list with the arrow, and leaves the folder out when the list is directly in the space', () => {
    expect(joinListPath('Work', ['Projects'], 'Backlog')).toBe('Work › Projects › Backlog');
    expect(joinListPath('Work', [], 'Inbox')).toBe('Work › Inbox');
  });
});
