import { it, expect, describe } from 'vitest';
import { ListTasksOutput, HierarchyOutput } from '@physalis/contracts';
import { DEFAULT_COLUMNS, type ListViewOptions } from '@physalis/ui';

import { createApiClient } from '../core/client';
import { listTasksParams, fetchListPage } from '../endpoints/list-page';
import { queryKeys } from '../query-keys/index';
import { actorDirectory } from './actors';
import { hierarchyIndex } from './hierarchy';
import { toListPage, nextPageOf } from './list-page';
import type { TaskContext } from './tasks';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SPACE = '00000000-0000-4000-8000-0000000000a1';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const TODO = '00000000-0000-4000-8000-0000000000d1';
const DOING = '00000000-0000-4000-8000-0000000000d2';
const DONE = '00000000-0000-4000-8000-0000000000d3';
const ME = '00000000-0000-4000-8000-0000000000f1';

const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: SPACE,
      name: 'Personal',
      folders: [],
      lists: [
        {
          id: LIST,
          name: 'Home',
          openCount: 3,
          statuses: [
            { id: TODO, name: 'To do', color: 'gray', group: 'not_started', isDefault: true },
            { id: DOING, name: 'Doing', color: 'blue', group: 'active', isDefault: true },
            { id: DONE, name: 'Done', color: 'green', group: 'closed', isDefault: true },
          ],
          docs: [],
        },
      ],
      docs: [],
    },
  ],
});
const CONTEXT: TaskContext = { index: hierarchyIndex(HIERARCHY), actors: actorDirectory([{ id: ME, kind: 'user', name: 'John Doe' }], ME) };
const STATUSES = CONTEXT.index.get(LIST)?.statuses ?? [];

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

  it('[web-api:summary-with-tags] the view tag filter goes as a repeatable tag, changes the query key and each task carries its tags', async () => {
    const TAG_A = '00000000-0000-4000-8000-000000000a01';
    const TAG_B = '00000000-0000-4000-8000-000000000a02';
    const urls: string[] = [];
    const tagged = { ...item(1, TODO, 'not_started', null), tags: [{ id: TAG_B, name: 'ui', color: 'pink' }, { id: TAG_A, name: 'backend', color: 'blue' }] };
    const api = createApiClient({
      fetch: (input) => {
        urls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        return Promise.resolve(new Response(JSON.stringify(page([tagged], null, 1)), { status: 200 }));
      },
    });
    const params = listTasksParams({ ...VIEW, tagIds: [TAG_A, TAG_B] });

    const output = await fetchListPage(api, WS, LIST, params, null);
    const data = toListPage([output], STATUSES, false, CONTEXT);

    expect(params.tag).toEqual([TAG_A, TAG_B]);
    expect(queryKeys.listTasks(WS, LIST, params)).not.toEqual(queryKeys.listTasks(WS, LIST, listTasksParams(VIEW)));
    expect(queryKeys.listTasks(WS, LIST, params)).toEqual(queryKeys.listTasks(WS, LIST, listTasksParams({ ...VIEW, tagIds: [TAG_A, TAG_B] })));
    expect(urls).toEqual([`/api/workspaces/${WS}/lists/${LIST}/tasks?sort=manual&tag=${TAG_A}&tag=${TAG_B}&showClosed=false&limit=50`]);
    expect(data.tasks[0]?.tags).toEqual([{ id: TAG_B, name: 'ui', color: 'pink' }, { id: TAG_A, name: 'backend', color: 'blue' }]);
  });

  it('[web:adapt-paginated-list] the first page goes without a cursor; the next one carries the nextCursor of the previous one and the same filters', async () => {
    const urls: string[] = [];
    const replies = [page([item(1, TODO, 'not_started', 'high')], 'cursor-2', 2), page([item(2, DOING, 'active', null)], null, 2)];
    const api = createApiClient({
      fetch: (input) => {
        urls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        return Promise.resolve(new Response(JSON.stringify(replies.shift()), { status: 200 }));
      },
    });
    const params = listTasksParams({ ...VIEW, sort: 'due', priorities: ['urgent', 'none'], types: ['bug'], query: 'pia' });

    const first = await fetchListPage(api, WS, LIST, params, null);
    const second = await fetchListPage(api, WS, LIST, params, nextPageOf(first));

    expect(nextPageOf(first)).toBe('cursor-2');
    expect(nextPageOf(second)).toBeNull();
    expect(urls).toEqual([
      `/api/workspaces/${WS}/lists/${LIST}/tasks?sort=due&priority=urgent&priority=none&type=bug&showClosed=false&q=pia&limit=50`,
      `/api/workspaces/${WS}/lists/${LIST}/tasks?sort=due&priority=urgent&priority=none&type=bug&showClosed=false&q=pia&limit=50&cursor=cursor-2`,
    ]);
  });

  it('[web:adapt-paginated-list] the loaded pages become status groups in the API order, with the total of all pages', () => {
    const pages = [
      page([item(1, TODO, 'not_started', 'high'), item(2, TODO, 'not_started', null)], 'cursor-2', 5),
      page([item(3, DOING, 'active', 'urgent')], 'cursor-3', 5),
    ];

    const data = toListPage(pages, STATUSES, false, CONTEXT);

    expect(data.loaded).toBe(3);
    expect(data.total).toBe(5);
    expect(data.tasks.map((task) => task.ref)).toEqual(['TASK-1', 'TASK-2', 'TASK-3']);
    expect(data.groups.map((group) => [group.status.name, group.tasks.map((task) => task.ref)])).toEqual([
      ['To do', ['TASK-1', 'TASK-2']],
      ['Doing', ['TASK-3']],
    ]);
    expect(data.priorityGroups.map((group) => [group.priority, group.tasks.map((task) => task.ref)])).toEqual([
      ['urgent', ['TASK-3']],
      ['high', ['TASK-1']],
      ['normal', []],
      ['none', ['TASK-2']],
    ]);
  });

  it('[web:adapt-paginated-list] with the closed ones, their group appears; a task that reappears on the next page does not repeat', () => {
    const pages = [
      page([item(1, TODO, 'not_started', null)], 'cursor-2', 2),
      page([item(1, TODO, 'not_started', null), item(4, DONE, 'closed', null)], null, 2),
    ];

    const data = toListPage(pages, STATUSES, true, CONTEXT);

    expect(data.tasks.map((task) => task.ref)).toEqual(['TASK-1', 'TASK-4']);
    expect(data.loaded).toBe(2);
    expect(data.groups.map((group) => [group.status.name, group.tasks.length])).toEqual([
      ['To do', 1],
      ['Doing', 0],
      ['Done', 1],
    ]);
  });

  it('[web:adapt-paginated-list] without any page, the list is empty and the total is zero', () => {
    expect(toListPage([], STATUSES, false, CONTEXT)).toMatchObject({ tasks: [], loaded: 0, total: 0 });
  });
});
