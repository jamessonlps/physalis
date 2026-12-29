import { it, expect, describe } from 'vitest';
import { ListFavoritesOutput, HierarchyOutput } from '@physalis/contracts';

import { favoriteItemsOf } from './favorites';
import { hierarchyIndex } from './hierarchy';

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

describe('[web-api:favorites-in-bar] the "Favorites" section and the star state', () => {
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

  it('[web-api:favorites-in-bar] the lists come before the tasks, with the location from the index (without the last segment), and the server order is kept', () => {
    expect(favoriteItemsOf(output, INDEX)).toEqual([
      { kind: 'list', id: LIST_IN_FOLDER, name: 'Renovation', location: 'Personal › Home' },
      { kind: 'list', id: LIST_IN_SPACE, name: 'Loose', location: 'Personal' },
      { kind: 'task', ref: 'TASK-3', title: 'Review the contract' },
      { kind: 'task', ref: 'TASK-9', title: 'Pay the bill' },
    ]);
  });

  it('[web-api:favorites-in-bar] the list that is not in the index disappears, and without favorites the section is empty', () => {
    expect(favoriteItemsOf(output, INDEX).some((item) => item.kind === 'list' && item.id === GONE_LIST)).toBe(false);
    expect(favoriteItemsOf(ListFavoritesOutput.parse({ lists: [], tasks: [] }), INDEX)).toEqual([]);
    expect(favoriteItemsOf(output, new Map()).map((item) => item.kind)).toEqual(['task', 'task']);
  });
});

describe('the favorites location uses the presenter path', () => {
  it('[web-api:activity-presenter] the favorite list shows its place without the last level, and the list straight in the space shows only the space', () => {
    const favorites = ListFavoritesOutput.parse({
      lists: [
        { listId: LIST_IN_FOLDER, favoritedAt: WHEN },
        { listId: LIST_IN_SPACE, favoritedAt: WHEN },
      ],
      tasks: [],
    });
    const locations = favoriteItemsOf(favorites, INDEX).flatMap((item) => (item.kind === 'list' ? [item.location] : []));

    expect(locations).toEqual(['Personal › Home', 'Personal']);
  });
});
