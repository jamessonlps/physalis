import { it, expect, describe } from 'vitest';
import { ListFavoritesOutput, HierarchyOutput } from '@physalis/contracts';

import { favoriteItemsOf } from '../mappers/favorites';
import { hierarchyIndex } from '../mappers/hierarchy';
import { isListFavorite, isTaskFavorite } from './favorites';

const SPACE = '00000000-0000-4000-8000-0000000000a1';
const FOLDER = '00000000-0000-4000-8000-0000000000b1';
const LIST_IN_FOLDER = '00000000-0000-4000-8000-0000000000c1';
const LIST_IN_SPACE = '00000000-0000-4000-8000-0000000000c2';
const GONE_LIST = '00000000-0000-4000-8000-0000000000c9';
const TASK_A = '00000000-0000-4000-8000-000000000101';
const TASK_B = '00000000-0000-4000-8000-000000000102';

const INDEX = hierarchyIndex(
  HierarchyOutput.parse({
    spaces: [
      {
        id: SPACE,
        name: 'Personal',
        folders: [{ id: FOLDER, name: 'Home', folders: [], lists: [{ id: LIST_IN_FOLDER, name: 'Renovation', openCount: 3, statuses: [], docs: [] }], docs: [] }],
        lists: [{ id: LIST_IN_SPACE, name: 'Loose', openCount: 0, statuses: [], docs: [] }],
        docs: [],
      },
    ],
  }),
);
const WHEN = '2026-11-16T12:00:00.000Z';

describe('[web-api:favorites-in-bar] the Favorites section and the star state', () => {
  const output = ListFavoritesOutput.parse({
    lists: [
      { listId: LIST_IN_FOLDER, favoritedAt: WHEN },
      { listId: GONE_LIST, favoritedAt: WHEN },
      { listId: LIST_IN_SPACE, favoritedAt: WHEN },
    ],
    tasks: [
      { taskId: TASK_A, ref: 'TASK-3', title: 'Review the contract', favoritedAt: WHEN },
      { taskId: TASK_B, ref: 'TASK-9', title: 'Pay the bill', favoritedAt: WHEN },
    ],
  });

  it('[web-api:favorites-in-bar] the list’s and the task’s star state come from the same query', () => {
    expect(isListFavorite(output, LIST_IN_FOLDER)).toBe(true);
    expect(isListFavorite(output, '00000000-0000-4000-8000-0000000000ff')).toBe(false);
    expect(isListFavorite(undefined, LIST_IN_FOLDER)).toBe(false);
    const items = favoriteItemsOf(output, INDEX);
    expect(isTaskFavorite(items, 'TASK-3')).toBe(true);
    expect(isTaskFavorite(items, 'TASK-4')).toBe(false);
    expect(isTaskFavorite([{ kind: 'list', id: 'TASK-3', name: 'x', location: '' }], 'TASK-3')).toBe(false);
    expect(isTaskFavorite([], 'TASK-3')).toBe(false);
  });
});
