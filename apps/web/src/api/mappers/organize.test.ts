import { it, expect, describe } from 'vitest';
import { TaskOutput, TaskSummary, HierarchyOutput } from '@physalis/contracts';

import { hierarchyIndex } from './hierarchy';
import { toMoveDestinations, toMoveSubjects, toParentCandidates, toParentCandidatePages } from './organize';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SPACE = id(1);
const SOURCE = id(10);
const DESTINATION = id(11);
const NO_DEFAULTS = id(12);
const TODO = id(20);
const DOING = id(21);
const REVIEW = id(22);
const DONE = id(23);
const DEST_TODO = id(30);
const DEST_REVIEW = id(31);
const DEST_DOING = id(32);
const DEST_DONE = id(33);
const LOOSE = id(40);

const status = (statusId: string, name: string, group: string, isDefault: boolean) => ({ id: statusId, name, color: 'gray', group, isDefault });

const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: SPACE,
      name: 'Home',
      folders: [],
      lists: [
        {
          id: SOURCE,
          name: 'Renovation',
          openCount: 2,
          statuses: [
            status(TODO, 'To do', 'not_started', true),
            status(DOING, 'Doing', 'active', true),
            status(REVIEW, 'Review', 'active', false),
            status(DONE, 'Done', 'closed', true),
          ],
          docs: [],
        },
        {
          id: DESTINATION,
          name: 'Moving',
          openCount: 0,
          statuses: [
            status(DEST_TODO, 'Pending', 'not_started', true),
            status(DEST_REVIEW, 'In review', 'active', false),
            status(DEST_DOING, 'Underway', 'active', true),
            status(DEST_DONE, 'Done', 'closed', true),
          ],
          docs: [],
        },
        { id: NO_DEFAULTS, name: 'No default', openCount: 0, statuses: [status(LOOSE, 'Released', 'active', false)], docs: [] },
      ],
      docs: [],
    },
  ],
});
const INDEX = hierarchyIndex(HIERARCHY);

function task(n: number, overrides: Record<string, unknown> = {}) {
  return TaskOutput.parse({
    id: id(100 + n),
    workspaceId: WS,
    ref: `TASK-${String(n)}`,
    title: `Task ${String(n)}`,
    descriptionMd: '',
    listId: SOURCE,
    parentTaskId: null,
    statusId: TODO,
    taskType: 'task',
    priority: null,
    startDate: null,
    dueDate: null,
    assigneeActorId: null,
    estimateMinutes: null,
    position: `a${String(n)}`,
    revision: n,
    authorActorId: id(2),
    updatedByActorId: id(2),
    createdAt: '2026-11-06T12:00:00.000Z',
    updatedAt: '2026-11-06T12:00:00.000Z',
    archivedAt: null,
    ...overrides,
  });
}

function summary(n: number, overrides: Record<string, unknown> = {}) {
  return TaskSummary.parse({
    id: id(100 + n),
    ref: `TASK-${String(n)}`,
    title: `Task ${String(n)}`,
    listId: SOURCE,
    parentTaskId: null,
    statusId: DOING,
    statusGroup: 'active',
    priority: null,
    taskType: 'task',
    startDate: null,
    dueDate: null,
    assigneeActorId: null,
    estimateMinutes: null,
    position: `a${String(n)}`,
    revision: 1,
    updatedByActorId: null,
    updatedAt: '2026-11-06T12:00:00.000Z',
    subtasks: { total: 0, closed: 0 },
    tags: [],
    checklist: { total: 0, closed: 0 },
    fields: {},
    blockedBy: 0,
    blocking: 0,
    ...overrides,
  });
}

describe('[web-api:default-by-group] default status of each group', () => {
  it('[web-api:default-by-group] the indexed hierarchy keeps the default of each group; a group without a default is left out', () => {
    expect(INDEX.get(DESTINATION)?.defaultStatus).toEqual({
      'not-started': { id: DEST_TODO, name: 'Pending', group: 'not-started', color: 'gray' },
      active: { id: DEST_DOING, name: 'Underway', group: 'active', color: 'gray' },
      closed: { id: DEST_DONE, name: 'Done', group: 'closed', color: 'gray' },
    });
    expect(INDEX.get(NO_DEFAULTS)?.defaultStatus).toEqual({});
  });

  it('[web-api:default-by-group] in the destinations, the default comes first within the group, and the groups stay in the API order', () => {
    const destinations = toMoveDestinations(INDEX);

    expect(destinations.map((destination) => destination.listId)).toEqual([SOURCE, DESTINATION, NO_DEFAULTS]);
    expect(destinations[1]?.statuses.map((item) => item.id)).toEqual([DEST_TODO, DEST_DOING, DEST_REVIEW, DEST_DONE]);
    expect(destinations[0]?.statuses.map((item) => item.id)).toEqual([TODO, DOING, REVIEW, DONE]);
    expect(destinations[2]?.statuses.map((item) => item.id)).toEqual([LOOSE]);
  });
});

describe('[web-api:organize] subjects of the move and parent candidates', () => {
  it('[web-api:organize] each task comes with its subtasks and statuses; the subtask chosen with the parent goes with it; the archived one is left out', () => {
    const mother = task(1);
    const child = task(2, { parentTaskId: mother.id, statusId: DOING });
    const archived = task(3, { archivedAt: '2026-11-07T12:00:00.000Z' });
    const loose = task(4, { parentTaskId: id(999), statusId: id(888) });

    const selection = toMoveSubjects(
      [
        { task: mother, subtasks: [summary(2, { parentTaskId: mother.id })] },
        { task: child, subtasks: [] },
        { task: archived, subtasks: [] },
        { task: loose, subtasks: [] },
      ],
      INDEX,
    );

    expect(selection.subjects).toEqual([
      {
        ref: 'TASK-1',
        title: 'Task 1',
        status: { id: TODO, name: 'To do', group: 'not-started', color: 'gray' },
        subtasks: [{ ref: 'TASK-2', title: 'Task 2', status: { id: DOING, name: 'Doing', group: 'active', color: 'gray' } }],
      },
      { ref: 'TASK-4', title: 'Task 4', status: { id: id(888), name: 'Not started', group: 'not-started' }, subtasks: [] },
    ]);
    expect(selection.items).toEqual([
      { taskId: mother.id, expectedRevision: 1 },
      { taskId: child.id, expectedRevision: 2 },
      { taskId: loose.id, expectedRevision: 4 },
    ]);
  });

  it('[web-api:organize] candidates: the same list without itself, in the order the API gave them, with the reason for whoever is already a subtask', () => {
    const me = { id: id(101), ref: 'TASK-1', listId: SOURCE };
    const loaded = [
      summary(5, { position: 'a2' }),
      summary(1),
      summary(2, { position: 'a1', parentTaskId: me.id }),
      summary(3, { position: 'a1', parentTaskId: id(105) }),
      summary(4, { position: 'a0', parentTaskId: id(777) }),
      summary(6, { listId: DESTINATION }),
      summary(7, { position: 'a', statusId: DONE, statusGroup: 'closed' }),
    ];

    expect(toParentCandidates(me, loaded, INDEX)).toEqual([
      { ref: 'TASK-5', title: 'Task 5', status: { id: DOING, name: 'Doing', group: 'active', color: 'gray' }, blockedReason: null },
      { ref: 'TASK-2', title: 'Task 2', status: { id: DOING, name: 'Doing', group: 'active', color: 'gray' }, blockedReason: 'Already a subtask of TASK-1.' },
      { ref: 'TASK-3', title: 'Task 3', status: { id: DOING, name: 'Doing', group: 'active', color: 'gray' }, blockedReason: 'Already a subtask of TASK-5.' },
      { ref: 'TASK-4', title: 'Task 4', status: { id: DOING, name: 'Doing', group: 'active', color: 'gray' }, blockedReason: 'Already a subtask of another task.' },
      { ref: 'TASK-7', title: 'Task 7', status: { id: DONE, name: 'Done', group: 'closed', color: 'gray' }, blockedReason: null },
    ]);
  });
});

describe('[web-api:parent-candidates-search] the candidates read from the server, one page at a time', () => {

  it('[web-api:parent-candidates-search] the pages become one list, in the API order, and the candidate that a write shifted to the next page appears only once', () => {
    const candidate = (n: number) => ({ ref: `TASK-${String(n)}`, title: `Task ${String(n)}`, status: { id: DOING, name: 'Doing', group: 'active' as const, color: 'gray' as const }, blockedReason: null });

    const merged = toParentCandidatePages([
      { items: [candidate(3), candidate(1)], nextCursor: 'c2' },
      { items: [candidate(1), candidate(2)], nextCursor: null },
    ]);

    expect(merged.map((item) => item.ref)).toEqual(['TASK-3', 'TASK-1', 'TASK-2']);
    expect(toParentCandidatePages([])).toEqual([]);
  });
});
