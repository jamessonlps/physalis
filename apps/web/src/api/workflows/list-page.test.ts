import { it, expect, describe } from 'vitest';

import { LIST_PAGE_SIZE } from '../endpoints/list-page';
import { listNeedsAllPages, listCanReorder } from './list-page';

describe('[web-api:list-all-pages] the List outside the status grouping', () => {
  const GROUPS = ['status', 'priority', 'type', 'assignee', 'tag', 'field:00000000-0000-4000-8000-0000000000e1'] as const;

  it('[web-api:list-all-pages] only the status grouping paginates by 50; all the others ask for all the pages', () => {
    expect(LIST_PAGE_SIZE).toBe(50);
    expect(GROUPS.filter((groupBy) => !listNeedsAllPages(groupBy))).toEqual(['status']);
    expect(GROUPS.filter((groupBy) => listNeedsAllPages(groupBy))).toEqual(['priority', 'type', 'assignee', 'tag', 'field:00000000-0000-4000-8000-0000000000e1']);
  });

  it('[web-api:list-all-pages] only the status reorders; outside it the List drag stays off', () => {
    expect(GROUPS.filter((groupBy) => listCanReorder(groupBy))).toEqual(['status']);
  });
});
