import { it, expect, describe } from 'vitest';
import {
  TaskLink,
  TaskSearchResult,
  MyWorkOutput,
  ListTaskActivityOutput,
  TaskSummary as ApiTaskSummary,
  TaskOutput,
  HierarchyOutput,
} from '@physalis/contracts';

import { actorDirectory } from './actors';
import { toDependencies, countBlocks } from './dependencies';
import { hierarchyIndex } from './hierarchy';
import { toMyWork } from './my-work';
import { toSearchResult } from './search';
import { toTaskSummary, toTaskView, toActivityEntries, type TaskContext } from './tasks';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SPACE = '00000000-0000-4000-8000-0000000000a1';
const FOLDER = '00000000-0000-4000-8000-0000000000b1';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const OTHER_LIST = '00000000-0000-4000-8000-0000000000c2';
const TODO = '00000000-0000-4000-8000-0000000000d1';
const DONE = '00000000-0000-4000-8000-0000000000d2';
const OTHER_TODO = '00000000-0000-4000-8000-0000000000d3';
const ME = '00000000-0000-4000-8000-0000000000f1';
const TASK = '00000000-0000-4000-8000-000000000101';
const TASK_2 = '00000000-0000-4000-8000-000000000102';
const TASK_3 = '00000000-0000-4000-8000-000000000103';
const LINK_1 = '00000000-0000-4000-8000-000000000e01';
const LINK_2 = '00000000-0000-4000-8000-000000000e02';
const LINK_3 = '00000000-0000-4000-8000-000000000e03';
const LINK_4 = '00000000-0000-4000-8000-000000000e04';

const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: SPACE,
      name: 'Personal',
      folders: [
        {
          id: FOLDER,
          name: 'Home',
          folders: [],
          lists: [
            {
              id: OTHER_LIST,
              name: 'Renovation',
              openCount: 1,
              statuses: [{ id: OTHER_TODO, name: 'Plan ahead', color: 'gray', group: 'not_started', isDefault: true }],
              docs: [],
            },
          ],
          docs: [],
        },
      ],
      lists: [
        {
          id: LIST,
          name: 'Tasks',
          openCount: 1,
          statuses: [
            { id: TODO, name: 'To do', color: 'gray', group: 'not_started', isDefault: true },
            { id: DONE, name: 'Done', color: 'green', group: 'closed', isDefault: true },
          ],
          docs: [],
        },
      ],
      docs: [],
    },
  ],
});
const INDEX = hierarchyIndex(HIERARCHY);
const CONTEXT: TaskContext = { index: INDEX, actors: actorDirectory([{ id: ME, kind: 'user', name: 'John Doe' }], ME) };

const linked = (id: string, ref: string, title: string, listId = LIST, statusId = TODO, statusGroup = 'not_started') => ({ id, ref, title, listId, statusId, statusGroup });
const A = linked(TASK_2, 'TASK-2', 'Buy paint');
const B = linked(TASK_3, 'TASK-10', 'Sand the wall', OTHER_LIST, OTHER_TODO);
const CLOSED = linked('00000000-0000-4000-8000-000000000104', 'TASK-4', 'Measure the room', LIST, DONE, 'closed');
const LINKS = [
  TaskLink.parse({ id: LINK_1, relation: 'blocked_by', task: A }),
  TaskLink.parse({ id: LINK_2, relation: 'blocks', task: B }),
  TaskLink.parse({ id: LINK_3, relation: 'related', task: CLOSED }),
];

function summary(overrides: Record<string, unknown> = {}) {
  return ApiTaskSummary.parse({
    id: TASK,
    ref: 'TASK-7',
    title: 'Paint the living room',
    listId: LIST,
    parentTaskId: null,
    statusId: TODO,
    statusGroup: 'not_started',
    priority: null,
    taskType: 'task',
    startDate: null,
    dueDate: null,
    assigneeActorId: null,
    estimateMinutes: null,
    position: 'a0',
    revision: 5,
    updatedByActorId: ME,
    updatedAt: '2026-11-08T14:00:00.000Z',
    subtasks: { total: 0, closed: 0 },
    tags: [],
    checklist: { total: 0, closed: 0 },
    fields: {},
    blockedBy: 0,
    blocking: 0,
    ...overrides,
  });
}

function task(overrides: Record<string, unknown> = {}) {
  return TaskOutput.parse({
    id: TASK,
    workspaceId: WS,
    ref: 'TASK-7',
    title: 'Paint the living room',
    descriptionMd: '',
    listId: LIST,
    parentTaskId: null,
    statusId: TODO,
    taskType: 'task',
    priority: null,
    startDate: null,
    dueDate: null,
    assigneeActorId: null,
    estimateMinutes: null,
    position: 'a1',
    revision: 5,
    authorActorId: ME,
    updatedByActorId: ME,
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-08T14:00:00.000Z',
    archivedAt: null,
    ...overrides,
  });
}

describe('[web-api:dependencies] links between tasks in the adapter', () => {

  it('[web-api:dependencies] toDependencies translates the relation, sets the status through the hierarchy and the list path with " › "', () => {
    const dependencies = toDependencies(LINKS, INDEX);

    expect(dependencies.map((item) => [item.id, item.kind, item.task.ref, item.task.title])).toEqual([
      [LINK_1, 'blocked-by', 'TASK-2', 'Buy paint'],
      [LINK_2, 'blocks', 'TASK-10', 'Sand the wall'],
      [LINK_3, 'related', 'TASK-4', 'Measure the room'],
    ]);
    expect(dependencies.map((item) => item.task.location)).toEqual(['Personal › Tasks', 'Personal › Home › Renovation', 'Personal › Tasks']);
    expect(dependencies.map((item) => [item.task.status.name, item.task.status.group])).toEqual([
      ['To do', 'not-started'],
      ['Plan ahead', 'not-started'],
      ['Done', 'closed'],
    ]);
    const gone = toDependencies([TaskLink.parse({ id: LINK_4, relation: 'related', task: linked(TASK_3, 'TASK-9', 'No list', '00000000-0000-4000-8000-0000000000c9') })], INDEX);
    expect(gone[0]?.task.location).toBe('');
    expect(gone[0]?.task.status.group).toBe('not-started');
  });

  it('[web-api:dependencies] countBlocks counts only the blocks links whose other end is not in the closed group; related does not count', () => {
    const closedBlocker = TaskLink.parse({ id: LINK_4, relation: 'blocked_by', task: CLOSED });
    const closedBlocked = TaskLink.parse({ id: LINK_4, relation: 'blocks', task: CLOSED });

    expect(countBlocks(LINKS)).toEqual({ blockedBy: 1, blocking: 1 });
    expect(countBlocks([...LINKS, closedBlocker, closedBlocked])).toEqual({ blockedBy: 1, blocking: 1 });
    expect(countBlocks([])).toEqual({ blockedBy: 0, blocking: 0 });
  });
});

describe('[web-api:summary-with-blockers] blockedBy, blocking and dependencies', () => {
  it('[web-api:summary-with-blockers] the summary maps blockedBy and blocking from the API (and no longer a fixed 0)', () => {
    expect(toTaskSummary(summary({ blockedBy: 3, blocking: 2 }), CONTEXT)).toMatchObject({ blockedBy: 3, blocking: 2 });
    expect(toTaskSummary(summary(), CONTEXT)).toMatchObject({ blockedBy: 0, blocking: 0 });
  });

  it('[web-api:summary-with-blockers] the search and "My work" map the two numbers of each result', () => {
    const hit = (id: string, overrides: Record<string, unknown>) =>
      TaskSearchResult.parse({ ...Object.fromEntries(Object.entries(summary({ id, ...overrides })).filter(([key]) => key !== 'position')), score: 1, snippet: null });
    const [first, second] = [hit(TASK, { blockedBy: 1, blocking: 4 }), hit(TASK_2, {})].map((item) => toSearchResult(item, CONTEXT, ['lexical']));
    const work = toMyWork(
      MyWorkOutput.parse({
        weekStart: '2026-11-08',
        weekEnd: '2026-11-14',
        overdue: { items: [summary({ blockedBy: 2, blocking: 0 })], total: 1 },
        week: { items: [summary({ id: TASK_2, ref: 'TASK-8', blocking: 5 })], total: 1 },
        done: { items: [], total: 0 },
      }),
      CONTEXT,
    );

    expect([first?.task.blockedBy, first?.task.blocking, second?.task.blockedBy, second?.task.blocking]).toEqual([1, 4, 0, 0]);
    const firstOf = (block: typeof work.overdue) => block.spaces[0]?.lists[0]?.statusGroups[0]?.tasks[0];
    expect(firstOf(work.overdue)).toMatchObject({ blockedBy: 2, blocking: 0 });
    expect(firstOf(work.week)).toMatchObject({ blockedBy: 0, blocking: 5 });
  });

  it('[web-api:summary-with-blockers] the detail carries the links as dependencies and the numbers of the open links; the subtasks, those of the summary itself', () => {
    const view = toTaskView(
      {
        task: task(),
        parent: null,
        subtasks: [summary({ id: TASK_3, ref: 'TASK-8', blockedBy: 1, blocking: 0 })],
        activity: [],
        tags: [],
        checklists: [],
        fieldValues: {},
        links: [...LINKS, TaskLink.parse({ id: LINK_4, relation: 'blocked_by', task: CLOSED })],
        recurrence: null,
      },
      CONTEXT,
      ME,
    );

    expect(view?.detail.dependencies.map((item) => item.kind)).toEqual(['blocked-by', 'blocks', 'related', 'blocked-by']);
    expect(view?.detail).toMatchObject({ blockedBy: 1, blocking: 1 });
    expect(view?.detail.subtaskItems[0]).toMatchObject({ blockedBy: 1, blocking: 0 });
    const without = toTaskView({ task: task(), parent: null, subtasks: [], activity: [], tags: [], checklists: [], fieldValues: {}, links: [], recurrence: null }, CONTEXT, ME);
    expect(without?.detail).toMatchObject({ blockedBy: 0, blocking: 0, dependencies: [] });
  });
});

describe('[web-api:link-activity] the activity sentences', () => {
  const base = { revision: null, createdAt: '2026-11-08T14:00:00.000Z', actor: { id: ME, kind: 'user', name: 'John Doe' }, session: null, changes: [] };
  const entry = (id: string, operation: string, relation: string) =>
    ({ ...base, id, operation, detail: { kind: 'link', linkId: LINK_1, relation, otherKind: 'task', ref: 'TASK-2' } });

  it('[web-api:link-activity] add_link becomes "now waits on", "now blocks" or "linked to" by the relation, and remove_link, "removed the link to", always with the ref', () => {
    const output = ListTaskActivityOutput.parse({
      items: [
        entry('00000000-0000-4000-8000-000000000301', 'add_link', 'blocked_by'),
        entry('00000000-0000-4000-8000-000000000302', 'add_link', 'blocks'),
        entry('00000000-0000-4000-8000-000000000303', 'add_link', 'related'),
        entry('00000000-0000-4000-8000-000000000304', 'remove_link', 'blocks'),
        entry('00000000-0000-4000-8000-000000000305', 'remove_link', 'related'),
      ],
      nextCursor: null,
    });

    const entries = toActivityEntries(output.items, [], CONTEXT.actors, ME);

    expect(entries.map((item) => [item.action, item.from, item.to])).toEqual([
      ['removed the link to', null, 'TASK-2'],
      ['removed the link to', null, 'TASK-2'],
      ['linked to', null, 'TASK-2'],
      ['now blocks', null, 'TASK-2'],
      ['now waits on', null, 'TASK-2'],
    ]);
    expect(entries[0]?.actor.name).toBe('John Doe');
  });
});

describe('the link location uses the presenter path', () => {
  it('[web-api:activity-presenter] the task on the other side shows the list path with the presenter separator, and empty if the list disappeared', () => {
    expect(toDependencies(LINKS, INDEX).map((item) => item.task.location)).toEqual(['Personal › Tasks', 'Personal › Home › Renovation', 'Personal › Tasks']);
    expect(toDependencies([TaskLink.parse({ id: LINK_4, relation: 'related', task: linked(TASK_3, 'TASK-9', 'No list', '00000000-0000-4000-8000-0000000000c9') })], INDEX)[0]?.task.location).toBe('');
  });
});
