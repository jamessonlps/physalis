import { it, expect, describe } from 'vitest';
import { DEFAULT_COLUMNS, type FilterGroup, type ListViewOptions, type FilterCondition } from '@physalis/ui';
import { ListTasksOutput } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { queryKeys } from '../query-keys/index';
import { listTasksParams, LIST_PAGE_SIZE, pruneFilter, fetchListPage } from './list-page';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const TODO = '00000000-0000-4000-8000-0000000000d1';
const ME = '00000000-0000-4000-8000-0000000000f1';

const VIEW: ListViewOptions = {
  sort: 'manual',
  groupBy: 'status',
  columns: [...DEFAULT_COLUMNS],
  priorities: [],
  types: [],
  showClosed: false,
  tagIds: [],
  cardFieldIds: [],
  query: '',
  filter: null,
};

function item(n: number, statusId: string, group: string, priority: string | null) {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    ref: `TASK-${String(n)}`,
    title: `Task ${String(n)}`,
    listId: LIST,
    parentTaskId: null,
    statusId,
    statusGroup: group,
    priority,
    taskType: 'task',
    startDate: null,
    dueDate: null,
    assigneeActorId: null,
    estimateMinutes: null,
    position: `a${String(n)}`,
    revision: 1,
    updatedByActorId: ME,
    updatedAt: '2026-11-09T10:00:00.000Z',
    subtasks: { total: 0, closed: 0 },
    tags: [],
    checklist: { total: 0, closed: 0 },
    fields: {},
    blockedBy: 0,
    blocking: 0,
  };
}

function page(items: unknown[], nextCursor: string | null, total: number) {
  return ListTasksOutput.parse({ items, nextCursor, total });
}

describe('paginated list', () => {
  it('[web:adapt-paginated-list] the view filters and sorting become the API query; without a filter, nothing is left in the request', () => {
    expect(listTasksParams(VIEW)).toEqual({ sort: 'manual', priority: [], type: [], tag: [], showClosed: false, q: null, filter: null, today: null, limit: LIST_PAGE_SIZE });
    expect(
      listTasksParams({ ...VIEW, sort: 'priority', priorities: ['urgent', 'none'], types: ['bug'], showClosed: true, query: '  pia ' }, 20),
    ).toEqual({ sort: 'priority', priority: ['urgent', 'none'], type: ['bug'], tag: [], showClosed: true, q: 'pia', filter: null, today: null, limit: 20 });
    expect(listTasksParams({ ...VIEW, query: 'x'.repeat(250) }).q).toHaveLength(200);
  });

  describe('[web-api:filter-in-list] the advanced filter and today in the request', () => {
    const condition = (id: string, field: FilterCondition['field'], operator: FilterCondition['operator'], value: FilterCondition['value']): FilterCondition => ({
      kind: 'condition',
      id,
      field,
      operator,
      value,
    });
    const complete = condition('a', 'priority', 'in', ['urgent']);
    const filter: FilterGroup = {
      kind: 'group',
      id: 'root',
      combinator: 'and',
      children: [
        complete,
        condition('b', 'title', 'contains', '   '),
        { kind: 'group', id: 'empty', combinator: 'or', children: [condition('c', 'tag', 'in', []), condition('d', 'estimate', 'gt', null)] },
        { kind: 'group', id: 'bottom', combinator: 'or', children: [condition('e', 'assignee', 'in', []), condition('f', 'blocked', 'yes', null)] },
      ],
    };

    it('[web-api:filter-in-list] prunes the incomplete condition and the empty group and sends the rest as JSON; without a complete condition the filter is null', () => {
      const pruned: FilterGroup = {
        ...filter,
        children: [complete, { kind: 'group', id: 'bottom', combinator: 'or', children: [condition('f', 'blocked', 'yes', null)] }],
      };

      expect(pruneFilter(filter)).toEqual(pruned);
      expect(listTasksParams({ ...VIEW, filter }).filter).toBe(JSON.stringify(pruned));
      expect(JSON.parse(listTasksParams({ ...VIEW, filter }).filter ?? '')).toEqual(pruned);
      const incompleteOnly: FilterGroup = { ...filter, children: [condition('b', 'title', 'contains', ''), filter.children[2] ?? complete] };
      expect(pruneFilter(incompleteOnly)).toBeNull();
      expect(listTasksParams({ ...VIEW, filter: incompleteOnly }).filter).toBeNull();
      expect(listTasksParams({ ...VIEW, filter: { ...filter, children: [] } }).filter).toBeNull();
      expect(listTasksParams({ ...VIEW, filter: { ...filter, children: [condition('x', 'assignee', 'empty', null)] } }).filter).not.toBeNull();
    });

    it('[web-api:filter-in-list] sends today only when a condition uses overdue, at any level', () => {
      const overdue = condition('o', 'due', 'overdue', null);
      const top: FilterGroup = { ...filter, children: [overdue] };
      const deep: FilterGroup = { ...filter, children: [complete, { kind: 'group', id: 'g', combinator: 'or', children: [overdue] }] };

      expect(listTasksParams({ ...VIEW, filter: top }, 50, '2026-11-18').today).toBe('2026-11-18');
      expect(listTasksParams({ ...VIEW, filter: deep }, 50, '2026-11-18').today).toBe('2026-11-18');
      expect(listTasksParams({ ...VIEW, filter }, 50, '2026-11-18').today).toBeNull();
      expect(listTasksParams(VIEW, 50, '2026-11-18').today).toBeNull();
      expect(listTasksParams({ ...VIEW, filter: { ...filter, children: [complete, { ...top, id: 'v', children: [condition('i', 'tag', 'in', [])] }] } }, 50, '2026-11-18').today).toBeNull();
    });

    it('[web-api:filter-in-list] the query key changes with the filter and with the day (only with overdue), and does not change with an incomplete condition', () => {
      const keyOf = (view: ListViewOptions, today: string) => queryKeys.listTasks(WS, LIST, listTasksParams(view, 50, today));
      const overdue: FilterGroup = { ...filter, children: [condition('o', 'due', 'overdue', null)] };
      const sameWithNoise: FilterGroup = { ...filter, children: [complete, condition('z', 'title', 'contains', ''), { kind: 'group', id: 'q', combinator: 'and', children: [] }] };

      expect(keyOf({ ...VIEW, filter }, '2026-11-18')).not.toEqual(keyOf(VIEW, '2026-11-18'));
      expect(keyOf({ ...VIEW, filter: sameWithNoise }, '2026-11-18')).toEqual(keyOf({ ...VIEW, filter: { ...filter, children: [complete] } }, '2026-11-18'));
      expect(keyOf({ ...VIEW, filter: { ...filter, children: [] } }, '2026-11-18')).toEqual(keyOf(VIEW, '2026-11-18'));
      expect(keyOf({ ...VIEW, filter: overdue }, '2026-11-18')).not.toEqual(keyOf({ ...VIEW, filter: overdue }, '2026-11-19'));
      expect(keyOf({ ...VIEW, filter }, '2026-11-18')).toEqual(keyOf({ ...VIEW, filter }, '2026-11-19'));
    });

    it('[web-api:filter-in-list] fetchListPage sends filter and today in the query, and the next page carries the same ones', async () => {
      const urls: string[] = [];
      const api = createApiClient({
        fetch: (input) => {
          urls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
          return Promise.resolve(new Response(JSON.stringify(page([item(1, TODO, 'not_started', 'urgent')], 'cursor-2', 2)), { status: 200 }));
        },
      });
      const overdue: FilterGroup = { ...filter, children: [complete, condition('o', 'due', 'overdue', null)] };
      const params = listTasksParams({ ...VIEW, filter: overdue }, 50, '2026-11-18');

      await fetchListPage(api, WS, LIST, params, null);
      await fetchListPage(api, WS, LIST, params, 'cursor-2');

      const first = new URL(urls[0] ?? '', 'http://x').searchParams;
      expect(JSON.parse(first.get('filter') ?? '')).toEqual(pruneFilter(overdue));
      expect(first.get('today')).toBe('2026-11-18');
      expect(first.get('cursor')).toBeNull();
      const second = new URL(urls[1] ?? '', 'http://x').searchParams;
      expect(second.get('filter')).toBe(first.get('filter'));
      expect(second.get('today')).toBe('2026-11-18');
      expect(second.get('cursor')).toBe('cursor-2');
      urls.length = 0;
      await fetchListPage(api, WS, LIST, listTasksParams(VIEW), null);
      expect(urls[0]).not.toContain('filter=');
      expect(urls[0]).not.toContain('today=');
    });
});
});
