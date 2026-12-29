import { beforeEach, describe, expect, it } from 'vitest';

import { getState, resetState } from './store';
import { activeViewOf, savedViewsOf } from './views';

beforeEach(() => {
  resetState();
});

describe('[web-api:default-board] the order of the source views in simulated mode', () => {
  it('[web-api:default-board] a list with no saved views starts with the Board and then the List, and each screen opens its source view', () => {
    const views = savedViewsOf(getState(), 'ideas');

    expect(views.map((view) => [view.id, view.name, view.kind, view.builtIn])).toEqual([
      ['board', 'Board', 'board', true],
      ['list', 'List', 'list', true],
    ]);
    expect(activeViewOf(getState(), 'ideas', undefined, 'board').id).toBe('board');
    expect(activeViewOf(getState(), 'ideas', undefined, 'list').id).toBe('list');
  });

  it('[web-api:default-board] the seed lists, with saved views (backend and interface), also start with the Board and then the List, and the saved ones come after', () => {
    for (const listId of ['backend', 'interface']) {
      const ids = savedViewsOf(getState(), listId).map((view) => view.id);
      expect(ids.slice(0, 2)).toEqual(['board', 'list']);
      expect(ids.slice(2).every((id) => id !== 'board' && id !== 'list')).toBe(true);
    }
    expect(savedViewsOf(getState(), 'backend').map((view) => view.id)).toContain('view-high-by-area');
  });
});
