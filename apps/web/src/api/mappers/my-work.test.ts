import { it, expect, describe } from 'vitest';
import { HierarchyOutput, TaskSummary } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { fetchMyWork } from '../endpoints/my-work';
import { actorDirectory } from './actors';
import { hierarchyIndex } from './hierarchy';
import { emptyMyWork, groupMyWork, toMyWork, workBlockOf, type WorkPlace } from './my-work';
import { toTaskSummary, type TaskContext } from './tasks';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SPACE = '00000000-0000-4000-8000-0000000000a1';
const FOLDER = '00000000-0000-4000-8000-0000000000b1';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const GONE_LIST = '00000000-0000-4000-8000-0000000000c9';
const TODO = '00000000-0000-4000-8000-0000000000d1';
const ME = '00000000-0000-4000-8000-0000000000f1';
const DOING = '00000000-0000-4000-8000-0000000000d2';
const DONE = '00000000-0000-4000-8000-0000000000d3';
const LOOSE_LIST = '00000000-0000-4000-8000-0000000000c2';
const OTHER_SPACE = '00000000-0000-4000-8000-0000000000a2';
const OTHER_LIST = '00000000-0000-4000-8000-0000000000c3';

const STATUSES = [
  { id: TODO, name: 'To do', color: 'gray', group: 'not_started', isDefault: true },
  { id: DOING, name: 'In progress', color: 'blue', group: 'active', isDefault: true },
  { id: DONE, name: 'Done', color: 'green', group: 'closed', isDefault: true },
];
const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: SPACE,
      name: 'Personal',
      folders: [{ id: FOLDER, name: 'Home', folders: [], lists: [{ id: LIST, name: 'Renovation', openCount: 1, statuses: STATUSES, docs: [] }], docs: [] }],
      lists: [{ id: LOOSE_LIST, name: 'Routine', openCount: 0, statuses: STATUSES.slice(0, 1), docs: [] }],
      docs: [],
    },
    {
      id: OTHER_SPACE,
      name: 'Work',
      folders: [],
      lists: [{ id: OTHER_LIST, name: 'Project', openCount: 0, statuses: STATUSES.slice(0, 1), docs: [] }],
      docs: [],
    },
  ],
});
const CONTEXT: TaskContext = { index: hierarchyIndex(HIERARCHY), actors: actorDirectory([{ id: ME, kind: 'user', name: 'John Doe' }], ME) };

function item(n: number, listId: string, dueDate: string, statusId: string = TODO, statusGroup: string = 'not_started') {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    ref: `TASK-${String(n)}`,
    title: `Task ${String(n)}`,
    listId,
    parentTaskId: null,
    statusId,
    statusGroup,
    priority: 'normal',
    taskType: 'task',
    startDate: null,
    dueDate,
    assigneeActorId: ME,
    estimateMinutes: null,
    position: 'a0',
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


describe('"My work"', () => {
  it('[web:my-work-tree] asks GET /my-work with today and the week start, and gives the three blocks as trees with the place and the statuses of the list', async () => {
    const urls: string[] = [];
    const api = createApiClient({
      fetch: (input) => {
        urls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        return Promise.resolve(
          new Response(
            JSON.stringify({
              weekStart: '2026-11-08',
              weekEnd: '2026-11-14',
              overdue: { items: [item(1, LIST, '2026-11-01'), item(2, GONE_LIST, '2026-11-05')], total: 250 },
              week: { items: [item(3, LIST, '2026-11-09')], total: 1 },
              done: { items: [item(4, LIST, '2026-11-10', DONE, 'closed')], total: 1 },
            }),
            { status: 200 },
          ),
        );
      },
    });

    const work = toMyWork(await fetchMyWork(api, WS, '2026-11-09', '2026-11-08'), CONTEXT);

    expect(urls).toEqual([`/api/workspaces/${WS}/my-work?today=2026-11-09&weekStart=2026-11-08`]);
    expect([work.weekStart, work.weekEnd]).toEqual(['2026-11-08', '2026-11-14']);
    expect(work.overdue.spaces.map((space) => [space.name, space.count, space.lists.map((list) => [list.name, list.count])])).toEqual([
      ['Personal', 1, [['Home › Renovation', 1]]],
      ['No space', 1, [['Unavailable list', 1]]],
    ]);
    const first = work.overdue.spaces[0]?.lists[0];
    expect(first?.statuses).toEqual([
      { id: TODO, name: 'To do', group: 'not-started', color: 'gray' },
      { id: DOING, name: 'In progress', group: 'active', color: 'blue' },
      { id: DONE, name: 'Done', group: 'closed', color: 'green' },
    ]);
    expect(first?.statusGroups[0]?.tasks[0]).toMatchObject({ ref: 'TASK-1', dueDate: '2026-11-01' });
    expect(work.week.spaces[0]?.lists[0]?.statusGroups[0]?.tasks[0]?.assignee).toMatchObject({ id: ME, isCurrentUser: true });
    expect(work.done.spaces[0]?.lists[0]?.statusGroups.map((group) => group.status.name)).toEqual(['Done']);
    expect([work.overdue.total, work.overdue.count, work.week.total, work.done.total]).toEqual([250, 2, 1, 1]);
    expect(work.openCount).toBe(251);
  });

  it('[web:my-work-tree] the spaces and lists follow the order of the sidebar, whatever the order of the tasks, and the statuses follow the order of the list', () => {
    const task = (n: number, listId: string, statusId: string, group: string) => ({
      task: toTaskSummary(TaskSummary.parse(item(n, listId, '2026-11-09', statusId, group)), CONTEXT),
      listId,
    });
    const tasks = [
      task(1, OTHER_LIST, TODO, 'not_started'),
      task(2, LOOSE_LIST, TODO, 'not_started'),
      task(3, LIST, DONE, 'closed'),
      task(4, LIST, TODO, 'not_started'),
      task(5, LIST, DOING, 'active'),
      task(6, LIST, TODO, 'not_started'),
    ];

    const block = workBlockOf('week', { tasks, total: 6 }, CONTEXT.index);

    expect(block.spaces.map((space) => [space.name, space.lists.map((list) => list.name)])).toEqual([
      ['Personal', ['Home › Renovation', 'Routine']],
      ['Work', ['Project']],
    ]);
    const reform = block.spaces[0]?.lists[0];
    expect(reform?.statusGroups.map((group) => group.status.name)).toEqual(['To do', 'In progress', 'Done']);
    expect(reform?.statusGroups.map((group) => group.tasks.map((entry) => entry.ref))).toEqual([['TASK-4', 'TASK-6'], ['TASK-5'], ['TASK-3']]);
    expect(block.spaces.map((space) => space.count)).toEqual([5, 1]);
    expect([block.count, block.total]).toEqual([6, 6]);
  });

  it('[web:my-work-tree] the list is named by its place inside the space, "Folder › List", and a list straight in the space by its own name', () => {
    const tasks = [
      { task: toTaskSummary(TaskSummary.parse(item(1, LIST, '2026-11-09')), CONTEXT), listId: LIST },
      { task: toTaskSummary(TaskSummary.parse(item(2, LOOSE_LIST, '2026-11-09')), CONTEXT), listId: LOOSE_LIST },
    ];

    const block = workBlockOf('week', { tasks, total: 2 }, CONTEXT.index);

    expect(block.spaces[0]?.lists.map((list) => list.name)).toEqual(['Home › Renovation', 'Routine']);
  });

  it('[web:my-work-tree] a list the index does not know, or without a place, goes under "No space" without breaking the tree, and the statuses it lacks come last', () => {
    const noPlace = new Map<string, WorkPlace>([...CONTEXT.index, [LIST, { path: [], statuses: [] }]]);
    const tasks = [
      { task: toTaskSummary(TaskSummary.parse(item(1, GONE_LIST, '2026-11-09', DOING, 'active')), CONTEXT), listId: GONE_LIST },
      { task: toTaskSummary(TaskSummary.parse(item(2, GONE_LIST, '2026-11-09', TODO, 'not_started')), CONTEXT), listId: GONE_LIST },
      { task: toTaskSummary(TaskSummary.parse(item(3, LIST, '2026-11-09')), CONTEXT), listId: LIST },
    ];

    const block = workBlockOf('week', { tasks, total: 3 }, noPlace);

    expect(block.spaces.map((space) => [space.key, space.name, space.count, space.lists.map((list) => list.name)])).toEqual([
      ['week/unknown', 'No space', 3, ['Unavailable list', 'Unavailable list']],
    ]);
    const lost = block.spaces[0]?.lists[0];
    expect(lost?.statuses).toEqual([]);
    expect(lost?.statusGroups.map((group) => group.tasks.map((entry) => entry.ref))).toEqual([['TASK-1'], ['TASK-2']]);
  });

  it('[web:my-work-tree] an empty block has no spaces and keeps its total, and the group keys carry the block so a space in two blocks has two keys', () => {
    const empty = workBlockOf('done', { tasks: [], total: 0 }, CONTEXT.index);
    const tasks = [{ task: toTaskSummary(TaskSummary.parse(item(1, LIST, '2026-11-09')), CONTEXT), listId: LIST }];

    const parts = { weekStart: '2026-11-08', weekEnd: '2026-11-14', overdue: { tasks, total: 1 }, week: { tasks, total: 1 }, done: { tasks: [], total: 0 } };
    const work = groupMyWork(parts, CONTEXT.index);

    expect(empty).toEqual({ spaces: [], count: 0, total: 0 });
    expect(work.overdue.spaces[0]?.key).toBe(`overdue/${SPACE}`);
    expect(work.week.spaces[0]?.key).toBe(`week/${SPACE}`);
    expect(work.week.spaces[0]?.lists[0]?.statusGroups[0]?.key).toBe(`week/${SPACE}/${LIST}/${TODO}`);
    expect(work.done.spaces).toEqual([]);
  });

  it('[web-api:summary-with-tags] each "My work" task carries its tags', async () => {
    const tags = [{ id: '00000000-0000-4000-8000-000000000a01', name: 'backend', color: 'blue' }];
    const api = createApiClient({
      fetch: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              weekStart: '2026-11-08',
              weekEnd: '2026-11-14',
              overdue: { items: [{ ...item(1, LIST, '2026-11-01'), tags }], total: 1 },
              week: { items: [item(3, LIST, '2026-11-09')], total: 1 },
              done: { items: [], total: 0 },
            }),
            { status: 200 },
          ),
        ),
    });

    const work = toMyWork(await fetchMyWork(api, WS, '2026-11-09', '2026-11-08'), CONTEXT);

    expect(work.overdue.spaces[0]?.lists[0]?.statusGroups[0]?.tasks[0]?.tags).toEqual(tags);
    expect(work.week.spaces[0]?.lists[0]?.statusGroups[0]?.tasks[0]?.tags).toEqual([]);
  });

  it('[web:my-work-tree] the week with no tasks has the week it shows and three empty blocks', () => {
    const empty = { spaces: [], count: 0, total: 0 };

    expect(emptyMyWork('2026-11-22')).toEqual({ weekStart: '2026-11-22', weekEnd: '2026-11-28', overdue: empty, week: empty, done: empty, openCount: 0 });
  });
});
