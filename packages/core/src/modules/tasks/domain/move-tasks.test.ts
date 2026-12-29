import { ListId, StatusId, TaskId, type DomainError, type StatusGroup } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { DUPLICATE_TASK, MOVE_TASKS_OPERATION, normalizeMoveTasksInput, planMoveTasks, type DestinationStatus, type MovingRow, type NormalizedMoveTasks } from './move-tasks.ts';
import { requestHash } from '../../../shared/domain/index.ts';

const uuid = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const task = (n: number) => TaskId.parse(uuid(n));
const status = (n: number) => StatusId.parse(uuid(500 + n));
const SOURCE = ListId.parse(uuid(900));
const OTHER_SOURCE = ListId.parse(uuid(901));
const DESTINATION = ListId.parse(uuid(902));

const TODO = status(1);
const DOING = status(2);
const REVIEW = status(3);
const DONE = status(4);
const DEST_TODO = status(11);
const DEST_DOING = status(12);
const DEST_REVIEW = status(13);
const DEST_DONE = status(14);
const GROUP_OF: Record<string, StatusGroup> = { [TODO]: 'not_started', [DOING]: 'active', [REVIEW]: 'active', [DONE]: 'closed' };

const DESTINATION_STATUSES: DestinationStatus[] = [
  { id: DEST_TODO, group: 'not_started', isDefault: true },
  { id: DEST_DOING, group: 'active', isDefault: true },
  { id: DEST_REVIEW, group: 'active', isDefault: false },
  { id: DEST_DONE, group: 'closed', isDefault: true },
];

function row(n: number, overrides: Partial<MovingRow> = {}): MovingRow {
  const statusId = overrides.statusId ?? TODO;
  return {
    id: task(n),
    ref: `TASK-${String(n)}`,
    listId: SOURCE,
    parentTaskId: null,
    statusId,
    statusGroup: GROUP_OF[statusId] ?? 'not_started',
    position: `a${String(n)}`,
    revision: 1,
    archived: false,
    deleted: false,
    ...overrides,
  };
}

function request(ids: readonly number[], extra: Partial<NormalizedMoveTasks> = {}): NormalizedMoveTasks {
  return { tasks: ids.map((n) => ({ taskId: task(n), expectedRevision: 1 })), toListId: DESTINATION, statusMap: null, ...extra };
}

function plan(rows: readonly MovingRow[], req: NormalizedMoveTasks, destination = DESTINATION_STATUSES) {
  return planMoveTasks({ request: req, rows, lockedListOf: new Map(rows.map((item) => [item.id, item.listId])), destination });
}

function errorOf(fn: () => unknown): DomainError {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

describe('[core:move-validations] normalization of the move request', () => {
  it('[core:move-validations] the same task repeated with the same revision counts once, and the tasks stay in id order', () => {
    const normalized = normalizeMoveTasksInput({
      tasks: [
        { taskId: task(3), expectedRevision: 2 },
        { taskId: task(1), expectedRevision: 1 },
        { taskId: task(3), expectedRevision: 2 },
      ],
      toListId: DESTINATION,
    });

    expect(normalized).toEqual({
      tasks: [
        { taskId: task(1), expectedRevision: 1 },
        { taskId: task(3), expectedRevision: 2 },
      ],
      toListId: DESTINATION,
      statusMap: null,
    });
  });

  it('[core:move-validations] the hash is stable: the order of the tasks and the repeats do not change the request; the map and the destination do', () => {
    const base = { toListId: DESTINATION, statusMap: [{ fromStatusId: TODO, toStatusId: DEST_TODO }] };
    const hashOf = (value: unknown) => requestHash(MOVE_TASKS_OPERATION, normalizeMoveTasksInput(value));
    const first = hashOf({ ...base, tasks: [{ taskId: task(1), expectedRevision: 1 }, { taskId: task(2), expectedRevision: 3 }] });

    expect(hashOf({ ...base, tasks: [{ taskId: task(2), expectedRevision: 3 }, { taskId: task(1), expectedRevision: 1 }, { taskId: task(2), expectedRevision: 3 }] })).toBe(first);
    expect(hashOf({ ...base, tasks: [{ taskId: task(1), expectedRevision: 1 }] })).not.toBe(first);
    expect(hashOf({ ...base, statusMap: [], tasks: [{ taskId: task(1), expectedRevision: 1 }, { taskId: task(2), expectedRevision: 3 }] })).not.toBe(first);
    expect(hashOf({ ...base, toListId: SOURCE, tasks: [{ taskId: task(1), expectedRevision: 1 }, { taskId: task(2), expectedRevision: 3 }] })).not.toBe(first);
  });

  it('[core:move-validations] the same task with different revisions is duplicate_task on repeat; a repeated fromStatusId is duplicate_status', () => {
    const error = errorOf(() =>
      normalizeMoveTasksInput({
        tasks: [
          { taskId: task(1), expectedRevision: 1 },
          { taskId: task(1), expectedRevision: 2 },
        ],
        toListId: DESTINATION,
        statusMap: [
          { fromStatusId: TODO, toStatusId: DEST_TODO },
          { fromStatusId: TODO, toStatusId: DEST_DOING },
        ],
      }),
    );

    expect(error).toEqual({
      kind: 'validation',
      issues: [
        { path: ['tasks', 1, 'taskId'], code: DUPLICATE_TASK },
        { path: ['statusMap', 1, 'fromStatusId'], code: 'duplicate_status' },
      ],
    });
  });

  it('[core:move-validations] the map stays in the order of the request (errors point to the entry), and the format is checked by the contract', () => {
    const statusMap = [
      { fromStatusId: DOING, toStatusId: DEST_DOING },
      { fromStatusId: TODO, toStatusId: DEST_TODO },
    ];

    expect(normalizeMoveTasksInput({ tasks: [{ taskId: task(1), expectedRevision: 1 }], toListId: DESTINATION, statusMap }).statusMap).toEqual(statusMap);
    expect(errorOf(() => normalizeMoveTasksInput({ tasks: [], toListId: 'x' }))).toMatchObject({ kind: 'validation' });
  });
});

describe('[core:move-validations] move plan: roots, subtasks and refusals', () => {
  it('[core:move-validations] the root takes its direct subtasks, including archived and deleted ones; only the visible ones count as visible', () => {
    const rows = [
      row(1, { position: 'a5' }),
      row(2, { parentTaskId: task(1), position: 'a1', statusId: DOING, statusGroup: 'active' }),
      row(3, { parentTaskId: task(1), position: 'a0', archived: true }),
      row(4, { parentTaskId: task(1), position: 'a2', deleted: true, statusId: DONE, statusGroup: 'closed' }),
    ];

    const result = plan(rows, request([1]));

    expect(result.tasks.map((entry) => [entry.task.id, entry.statusId, entry.parentTaskId, entry.rootTaskId, entry.isRoot, entry.visible])).toEqual([
      [task(1), DEST_TODO, null, task(1), true, true],
      [task(3), DEST_TODO, task(1), task(1), false, false],
      [task(2), DEST_DOING, task(1), task(1), false, true],
      [task(4), DEST_DONE, task(1), task(1), false, false],
    ]);
  });

  it('[core:move-validations] a subtask requested together with its parent goes with the parent; requested on its own, it becomes a root (with no parent in the destination)', () => {
    const rows = [row(1), row(2, { parentTaskId: task(1) }), row(3, { parentTaskId: task(9) })];

    const result = plan(rows, request([1, 2, 3]));

    expect(result.tasks.map((entry) => [entry.task.id, entry.isRoot, entry.parentTaskId])).toEqual([
      [task(1), true, null],
      [task(2), false, task(1)],
      [task(3), true, null],
    ]);
  });

  it('[core:move-validations] roots from different lists go in the (position, id) order they had before', () => {
    const rows = [row(3, { position: 'a1' }), row(1, { position: 'a1', listId: OTHER_SOURCE }), row(2, { position: 'a0' }), row(4, { position: 'Zz' })];

    expect(plan(rows, request([1, 2, 3, 4])).tasks.map((entry) => entry.task.id)).toEqual([task(4), task(2), task(1), task(3)]);
  });

  it('[core:move-validations] with a statusMap, each status goes to its destination in the map, even one from another group; entries that are not used are ignored', () => {
    const rows = [row(1, { statusId: DOING, statusGroup: 'active' }), row(2, { parentTaskId: task(1), statusId: REVIEW, statusGroup: 'active' })];
    const statusMap = [
      { fromStatusId: DOING, toStatusId: DEST_DONE },
      { fromStatusId: REVIEW, toStatusId: DEST_REVIEW },
      { fromStatusId: DONE, toStatusId: status(99) },
    ];

    expect(plan(rows, request([1], { statusMap })).tasks.map((entry) => entry.statusId)).toEqual([DEST_DONE, DEST_REVIEW]);
  });

  it('[core:move-validations] without a statusMap, the default of the same group in the destination applies, never the extra status of the group', () => {
    const rows = [row(1, { statusId: REVIEW, statusGroup: 'active' }), row(2, { statusId: DONE, statusGroup: 'closed' })];

    expect(plan(rows, request([1, 2])).tasks.map((entry) => entry.statusId)).toEqual([DEST_DOING, DEST_DONE]);
  });

  it('[core:move-validations] with a statusMap, an archived one without an entry keeps the default of the group; a visible one without an entry is status_mapping', () => {
    const archived = [row(1), row(2, { parentTaskId: task(1), archived: true, statusId: DOING, statusGroup: 'active' })];
    const statusMap = [{ fromStatusId: TODO, toStatusId: DEST_TODO }];

    expect(plan(archived, request([1], { statusMap })).tasks.map((entry) => entry.statusId)).toEqual([DEST_TODO, DEST_DOING]);
    const visible = [row(1), row(2, { parentTaskId: task(1), statusId: DOING, statusGroup: 'active' }), row(3, { parentTaskId: task(1), statusId: REVIEW, statusGroup: 'active' })];
    expect(errorOf(() => plan(visible, request([1], { statusMap })))).toEqual({ kind: 'validation', issues: [{ path: ['statusMap'], code: 'status_mapping' }] });
  });

  it('[core:move-validations] a map destination outside the destination list is status_outside_list on the entry used, once per entry', () => {
    const rows = [row(1), row(2, { parentTaskId: task(1) })];
    const statusMap = [
      { fromStatusId: DOING, toStatusId: status(98) },
      { fromStatusId: TODO, toStatusId: TODO },
    ];

    expect(errorOf(() => plan(rows, request([1], { statusMap })))).toEqual({
      kind: 'validation',
      issues: [{ path: ['statusMap', 1, 'toStatusId'], code: 'status_outside_list' }],
    });
  });

  it('[core:move-validations] a group with no default in the destination is status_mapping (also for the archived one)', () => {
    const noDefaults = DESTINATION_STATUSES.map((item) => ({ ...item, isDefault: item.group !== 'active' }));
    const rows = [row(1), row(2, { parentTaskId: task(1), archived: true, statusId: DOING, statusGroup: 'active' })];

    expect(errorOf(() => plan(rows, request([1]), noDefaults))).toEqual({ kind: 'validation', issues: [{ path: ['statusMap'], code: 'status_mapping' }] });
  });

  it('[core:move-validations] a requested task that does not exist, is deleted or is archived is not_found task', () => {
    expect(errorOf(() => plan([row(1)], request([1, 2])))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(errorOf(() => plan([row(1, { deleted: true })], request([1])))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(errorOf(() => plan([row(1, { archived: true })], request([1])))).toEqual({ kind: 'not_found', resource: 'task' });
  });

  it('[core:move-validations] a requested task outside the locked list is conflict revision; any already in the destination is same_list; a mismatched revision is conflict revision', () => {
    const moved = planMoveTasks.bind(null, {
      request: request([1]),
      rows: [row(1, { listId: OTHER_SOURCE })],
      lockedListOf: new Map([[task(1), SOURCE]]),
      destination: DESTINATION_STATUSES,
    });
    expect(errorOf(moved)).toEqual({ kind: 'conflict', reason: 'revision' });
    expect(errorOf(() => plan([row(1), row(2, { listId: DESTINATION })], request([1, 2])))).toEqual({
      kind: 'validation',
      issues: [{ path: ['toListId'], code: 'same_list' }],
    });
    expect(errorOf(() => plan([row(1, { revision: 2 })], request([1])))).toEqual({ kind: 'conflict', reason: 'revision' });
    expect(errorOf(() => plan([row(1), row(2, { parentTaskId: task(1), revision: 4 })], request([1, 2])))).toEqual({ kind: 'conflict', reason: 'revision' });
  });
});
