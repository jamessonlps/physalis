import { DEFAULT_COLUMNS, type ListViewOptions } from '@physalis/ui';
import { describe, expect, it, vi } from 'vitest';

import { createViewDrafts, draftKey, viewDrafts } from './view-drafts';

const BASE: ListViewOptions = {
  sort: 'manual',
  groupBy: 'status',
  columns: [...DEFAULT_COLUMNS],
  priorities: [],
  types: [],
  showClosed: true,
  tagIds: [],
  cardFieldIds: [],
  query: '',
  filter: null,
};

describe('[web-api:views-draft] the views’ draft, in memory only', () => {
  it('[web-api:views-draft] changing creates the view’s draft from the saved options, and changing again goes on top of the draft', () => {
    const drafts = createViewDrafts();

    expect(drafts.get('list-1', 'list')).toBeUndefined();
    drafts.change('list-1', 'list', BASE, { sort: 'due' });
    drafts.change('list-1', 'list', { ...BASE, query: 'does not count: there is already a draft' }, { groupBy: 'priority' });

    expect(drafts.get('list-1', 'list')).toEqual({ ...BASE, sort: 'due', groupBy: 'priority' });
    expect(BASE.sort).toBe('manual');
  });

  it('[web-api:views-draft] each view and each list has its own draft: the List and the Board, and two lists, are independent', () => {
    const drafts = createViewDrafts();

    drafts.change('list-1', 'list', BASE, { sort: 'due' });
    drafts.change('list-1', 'board', BASE, { sort: 'priority' });
    drafts.change('list-2', 'list', BASE, { query: 'x' });

    expect(drafts.get('list-1', 'list')?.sort).toBe('due');
    expect(drafts.get('list-1', 'board')?.sort).toBe('priority');
    expect(drafts.get('list-2', 'list')?.query).toBe('x');
    expect(drafts.get('list-2', 'board')).toBeUndefined();
    expect(draftKey('list-1', 'board')).toBe('list-1:board');
  });

  it('[web-api:views-draft] discarding removes only that view’s draft, and whoever subscribes is told of each change (and of no discard when there is no draft)', () => {
    const drafts = createViewDrafts();
    const listener = vi.fn();
    const unsubscribe = drafts.subscribe(listener);

    drafts.change('list-1', 'list', BASE, { sort: 'due' });
    drafts.change('list-1', 'board', BASE, { sort: 'due' });
    drafts.discard('list-1', 'list');
    drafts.discard('list-1', 'list');

    expect(drafts.get('list-1', 'list')).toBeUndefined();
    expect(drafts.get('list-1', 'board')).toBeDefined();
    expect(listener).toHaveBeenCalledTimes(3);
    unsubscribe();
    drafts.change('list-1', 'list', BASE, { sort: 'due' });
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('[web-api:views-draft] the draft is the same object until it changes (it serves as a snapshot), and the tab’s storage is a single one', () => {
    const drafts = createViewDrafts();
    drafts.change('list-1', 'list', BASE, { sort: 'due' });

    expect(drafts.get('list-1', 'list')).toBe(drafts.get('list-1', 'list'));
    expect(viewDrafts.get('list-without-draft', 'list')).toBeUndefined();
    expect(createViewDrafts()).not.toBe(viewDrafts);
  });
});
