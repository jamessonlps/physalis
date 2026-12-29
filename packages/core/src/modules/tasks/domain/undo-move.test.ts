import { ListId, StatusId, TaskId, type DomainError } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { DUPLICATE_TASK } from './move-tasks.ts';
import { requestHash } from '../../../shared/domain/index.ts';
import {
  normalizeUndoMoveInput,
  planUndoMove,
  UNDO_MOVE_TASKS_OPERATION,
  type FormerParent,
  type MovePlace,
  type MoveRecord,
  type UndoTaskRow,
  type UndoUnit,
} from './undo-move.ts';

const uuid = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const task = (n: number) => TaskId.parse(uuid(n));
const SOURCE = ListId.parse(uuid(900));
const DESTINATION = ListId.parse(uuid(902));
const OLD_STATUS = StatusId.parse(uuid(501));
const NEW_STATUS = StatusId.parse(uuid(511));
const MOTHER = task(50);

function current(n: number, overrides: Partial<UndoTaskRow> = {}): UndoTaskRow {
  return {
    id: task(n),
    ref: `TASK-${String(n)}`,
    revision: 2,
    listId: DESTINATION,
    parentTaskId: null,
    statusId: NEW_STATUS,
    position: `b${String(n)}`,
    archived: false,
    ...overrides,
  };
}

function before(n: number, parentTaskId: TaskId | null = null): MovePlace {
  return { listId: SOURCE, statusId: OLD_STATUS, parentTaskId, position: `a${String(n)}` };
}

function record(n: number, root: number, beforePlace = before(n), revision = 2): MoveRecord {
  return {
    itemId: task(n),
    revision,
    before: beforePlace,
    after: { listId: DESTINATION, statusId: NEW_STATUS, parentTaskId: n === root ? null : task(root), position: `b${String(n)}`, rootTaskId: task(root) },
  };
}

interface World {
  tasks: UndoTaskRow[];
  records: MoveRecord[];
  formerParents?: Map<TaskId, FormerParent>;
  deletedStatuses?: readonly StatusId[];
}

function plan(world: World, items: readonly [number, number][]) {
  const byId = new Map(world.tasks.map((row) => [row.id, row]));
  const unit = (rootId: TaskId): UndoUnit => ({ root: byId.get(rootId), children: world.tasks.filter((row) => row.parentTaskId === rootId) });
  return planUndoMove({
    items: items.map(([n, revision]) => {
      const row = byId.get(task(n));
      if (row === undefined) throw new Error('request task missing');
      return { item: { taskId: task(n), revision }, task: row };
    }),
    record: (itemId, revision) => world.records.find((entry) => entry.itemId === itemId && entry.revision === revision),
    unit,
    formerParent: (parentId) => world.formerParents?.get(parentId),
    statusExists: (statusId) => !(world.deletedStatuses ?? []).includes(statusId),
  });
}

const effects = (result: ReturnType<typeof plan>) => result.items.map((item) => [item.task.ref, item.effect, item.reason]);

function errorOf(fn: () => unknown): DomainError {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

describe('[core:move-validations] normalization of the undo', () => {
  it('[core:move-validations] a repeated item counts once, in id order, and the hash does not depend on the order', () => {
    const one = normalizeUndoMoveInput({ moves: [{ taskId: task(2), revision: 3 }, { taskId: task(1), revision: 2 }, { taskId: task(2), revision: 3 }] });
    const other = normalizeUndoMoveInput({ moves: [{ taskId: task(1), revision: 2 }, { taskId: task(2), revision: 3 }] });

    expect(one).toEqual({ moves: [{ taskId: task(1), revision: 2 }, { taskId: task(2), revision: 3 }] });
    expect(requestHash(UNDO_MOVE_TASKS_OPERATION, one)).toBe(requestHash(UNDO_MOVE_TASKS_OPERATION, other));
  });

  it('[core:move-validations] the same task with different revisions is duplicate_task on repeat', () => {
    expect(errorOf(() => normalizeUndoMoveInput({ moves: [{ taskId: task(1), revision: 2 }, { taskId: task(1), revision: 3 }] }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['moves', 1, 'taskId'], code: DUPLICATE_TASK }],
    });
  });
});

describe('[core:move-validations] undo plan by unit', () => {
  it('[core:move-validations] the root and the subtasks (archived included) return to their place from before; one item per requested task', () => {
    const world: World = {
      tasks: [current(1), current(2, { parentTaskId: task(1) }), current(3, { parentTaskId: task(1), archived: true })],
      records: [record(1, 1), record(2, 1, before(2, task(1))), record(3, 1, before(3, task(1)))],
    };

    const result = plan(world, [
      [1, 2],
      [2, 2],
    ]);

    expect(effects(result)).toEqual([
      ['TASK-1', 'restored', null],
      ['TASK-2', 'restored', null],
    ]);
    expect(result.restores.map((restore) => [restore.task.id, restore.to])).toEqual([
      [task(1), before(1)],
      [task(2), before(2, task(1))],
      [task(3), before(3, task(1))],
    ]);
  });

  it('[core:move-validations] a revision that is not the current one, or that is not from a move, stays as it is', () => {
    const world: World = { tasks: [current(1, { revision: 3 }), current(4)], records: [record(1, 1)] };

    const result = plan(world, [
      [1, 2],
      [4, 2],
    ]);

    expect(effects(result)).toEqual([
      ['TASK-1', 'kept', 'changed_after_move'],
      ['TASK-4', 'kept', 'changed_after_move'],
    ]);
    expect(result.restores).toEqual([]);
  });

  it('[core:move-validations] a root or subtask that changed later, or a subtask that came in later (with no move with the same root), holds the whole unit', () => {
    const changedChild: World = {
      tasks: [current(1), current(2, { parentTaskId: task(1), revision: 3 })],
      records: [record(1, 1), record(2, 1, before(2, task(1)))],
    };
    const newChild: World = {
      tasks: [current(1), current(5, { parentTaskId: task(1), revision: 1 })],
      records: [record(1, 1), record(5, 9, before(5), 1)],
    };

    const changedRoot: World = {
      tasks: [current(1, { revision: 3 }), current(2, { parentTaskId: task(1) })],
      records: [record(1, 1), record(2, 1, before(2, task(1)))],
    };

    expect(effects(plan(changedChild, [[1, 2]]))).toEqual([['TASK-1', 'kept', 'changed_after_move']]);
    expect(effects(plan(changedRoot, [[2, 2]]))).toEqual([['TASK-2', 'kept', 'changed_after_move']]);
    expect(effects(plan(newChild, [[1, 2]]))).toEqual([['TASK-1', 'kept', 'changed_after_move']]);
  });

  it('[core:move-validations] a requested item of the unit that changed later holds the unit, even with another item up to date', () => {
    const world: World = {
      tasks: [current(1, { revision: 3 }), current(2, { parentTaskId: task(1), revision: 3 })],
      records: [record(1, 1, before(1), 3), record(2, 1, before(2, task(1)), 3)],
    };

    expect(
      effects(
        plan(world, [
          [1, 2],
          [2, 3],
        ]),
      ),
    ).toEqual([
      ['TASK-1', 'kept', 'changed_after_move'],
      ['TASK-2', 'kept', 'changed_after_move'],
    ]);
  });

  it('[core:move-validations] a root that no longer exists holds the unit of the requested subtask', () => {
    const world: World = { tasks: [current(2, { parentTaskId: task(1) })], records: [record(2, 1, before(2, task(1)))] };

    expect(effects(plan(world, [[2, 2]]))).toEqual([['TASK-2', 'kept', 'changed_after_move']]);
  });

  it('[core:move-validations] a subtask moved on its own returns to its parent from before only if that parent is top-level, not archived or deleted, and in the source list', () => {
    const accepting: FormerParent = { listId: SOURCE, parentTaskId: null, archived: false, deleted: false };
    const worldWith = (former: FormerParent | undefined): World => ({
      tasks: [current(1)],
      records: [record(1, 1, before(1, MOTHER))],
      ...(former === undefined ? {} : { formerParents: new Map([[MOTHER, former]]) }),
    });

    expect(effects(plan(worldWith(accepting), [[1, 2]]))).toEqual([['TASK-1', 'restored', null]]);
    for (const former of [
      undefined,
      { ...accepting, deleted: true },
      { ...accepting, archived: true },
      { ...accepting, parentTaskId: task(60) },
      { ...accepting, listId: DESTINATION },
    ]) {
      expect(effects(plan(worldWith(former), [[1, 2]]))).toEqual([['TASK-1', 'kept', 'changed_after_move']]);
    }
  });

  it('[core:status-undo-deleted-status] a status from before that was deleted after the move, when it belongs to a subtask, holds the whole unit', () => {
    const otherStatus = StatusId.parse(uuid(502));
    const world: World = {
      tasks: [current(1), current(2, { parentTaskId: task(1) })],
      records: [record(1, 1), record(2, 1, { ...before(2), statusId: otherStatus })],
      deletedStatuses: [otherStatus],
    };

    expect(effects(plan(world, [[1, 2]]))).toEqual([['TASK-1', 'kept', 'changed_after_move']]);
    expect(effects(plan({ ...world, deletedStatuses: [] }, [[1, 2]]))).toEqual([['TASK-1', 'restored', null]]);
  });
});
