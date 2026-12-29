import { describe, expect, it } from 'vitest';
import {
  StatusId,
  DUPLICATE_STATUS,
  duplicateStatusIssues,
  HierarchyOutput,
  HierarchyStatus,
  MOVE_TASKS_MAX,
  MoveTasksInput,
  MoveTasksResponse,
  SetTaskParentInput,
  SetTaskParentResponse,
  UNDO_MOVES_MAX,
  UndoMoveTasksInput,
  UndoMoveTasksResponse,
} from './index.ts';

const id = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const LIST = id(900);
const items = (count: number) => Array.from({ length: count }, (_, index) => ({ taskId: id(index + 1), expectedRevision: 1 }));
const moves = (count: number) => Array.from({ length: count }, (_, index) => ({ taskId: id(index + 1), revision: 2 }));

function issuesOf(result: { success: boolean; error?: { issues: readonly { path: PropertyKey[]; code: string }[] } }) {
  expect(result.success).toBe(false);
  return (result.error?.issues ?? []).map((issue) => ({ path: issue.path.map(String).join('.'), code: issue.code }));
}

describe('[contracts:move-reparent] move and reparent contracts', () => {
  it('[contracts:move-reparent] move accepts 1 to 100 tasks; 0 and 101 are refused in tasks', () => {
    expect(MoveTasksInput.safeParse({ tasks: items(1), toListId: LIST }).success).toBe(true);
    expect(MoveTasksInput.safeParse({ tasks: items(MOVE_TASKS_MAX), toListId: LIST }).success).toBe(true);

    expect(issuesOf(MoveTasksInput.safeParse({ tasks: [], toListId: LIST }))).toEqual([{ path: 'tasks', code: 'too_small' }]);
    expect(issuesOf(MoveTasksInput.safeParse({ tasks: items(MOVE_TASKS_MAX + 1), toListId: LIST }))).toEqual([{ path: 'tasks', code: 'too_big' }]);
    expect(MOVE_TASKS_MAX).toBe(100);
  });

  it('[contracts:move-reparent] each task to move carries a valid id and expected revision; the target is an id', () => {
    const result = MoveTasksInput.safeParse({ tasks: [{ taskId: 'TASK-1', expectedRevision: 0 }], toListId: 'list' });

    expect(issuesOf(result)).toEqual([
      { path: 'tasks.0.taskId', code: 'invalid_format' },
      { path: 'tasks.0.expectedRevision', code: 'too_small' },
      { path: 'toListId', code: 'invalid_format' },
    ]);
  });

  it('[contracts:move-reparent] the statusMap is optional; with it, each entry carries both ids', () => {
    const parsed = MoveTasksInput.parse({
      tasks: items(1),
      toListId: LIST,
      statusMap: [{ fromStatusId: id(10), toStatusId: id(20) }],
    });

    expect(parsed.statusMap).toEqual([{ fromStatusId: id(10), toStatusId: id(20) }]);
    expect(MoveTasksInput.parse({ tasks: items(1), toListId: LIST }).statusMap).toBeUndefined();
    expect(issuesOf(MoveTasksInput.safeParse({ tasks: items(1), toListId: LIST, statusMap: [{ fromStatusId: id(10) }] }))).toEqual([
      { path: 'statusMap.0.toStatusId', code: 'invalid_type' },
    ]);
  });

  it('[contracts:move-reparent] statusMap with a repeated fromStatusId: duplicate_status on the fromStatusId of each repeat', () => {
    const entry = (from: number, to: number) => ({ fromStatusId: StatusId.parse(id(from)), toStatusId: StatusId.parse(id(to)) });
    const statusMap = [entry(10, 20), entry(11, 20), entry(10, 21), entry(10, 20)];

    expect(duplicateStatusIssues(statusMap)).toEqual([
      { path: ['statusMap', 2, 'fromStatusId'], code: DUPLICATE_STATUS },
      { path: ['statusMap', 3, 'fromStatusId'], code: DUPLICATE_STATUS },
    ]);
    expect(DUPLICATE_STATUS).toBe('duplicate_status');
    expect(duplicateStatusIssues(statusMap.slice(0, 2))).toEqual([]);
    expect(duplicateStatusIssues([])).toEqual([]);
  });

  it('[contracts:move-reparent] undo accepts 1 to 1000 items with the move revision', () => {
    expect(UndoMoveTasksInput.safeParse({ moves: moves(1) }).success).toBe(true);
    expect(UndoMoveTasksInput.safeParse({ moves: moves(UNDO_MOVES_MAX) }).success).toBe(true);

    expect(issuesOf(UndoMoveTasksInput.safeParse({ moves: [] }))).toEqual([{ path: 'moves', code: 'too_small' }]);
    expect(issuesOf(UndoMoveTasksInput.safeParse({ moves: moves(UNDO_MOVES_MAX + 1) }))).toEqual([{ path: 'moves', code: 'too_big' }]);
    expect(issuesOf(UndoMoveTasksInput.safeParse({ moves: [{ taskId: id(1) }] }))).toEqual([{ path: 'moves.0.revision', code: 'invalid_type' }]);
    expect(UNDO_MOVES_MAX).toBe(1000);
  });

  it('[contracts:move-reparent] move and undo responses: new revision starting at 2, effect and reason from the contract', () => {
    const moved = { id: id(1), ref: 'TASK-1', statusId: id(20), parentTaskId: null, revision: 2 };

    expect(MoveTasksResponse.parse({ toListId: LIST, moved: [moved] }).moved).toEqual([moved]);
    expect(MoveTasksResponse.safeParse({ toListId: LIST, moved: [{ ...moved, revision: 1 }] }).success).toBe(false);
    expect(
      UndoMoveTasksResponse.parse({
        items: [
          { id: id(1), ref: 'TASK-1', effect: 'restored', reason: null },
          { id: id(2), ref: 'TASK-2', effect: 'kept', reason: 'changed_after_move' },
        ],
      }).items,
    ).toHaveLength(2);
    expect(UndoMoveTasksResponse.safeParse({ items: [{ id: id(1), ref: 'TASK-1', effect: 'archive', reason: null }] }).success).toBe(false);
  });

  it('[contracts:move-reparent] reparent: parentTaskId null promotes; absent is refused (it does not become null)', () => {
    expect(SetTaskParentInput.parse({ taskId: id(1), expectedRevision: 3, parentTaskId: null }).parentTaskId).toBeNull();
    expect(SetTaskParentInput.parse({ taskId: id(1), expectedRevision: 3, parentTaskId: id(2) }).parentTaskId).toBe(id(2));

    expect(issuesOf(SetTaskParentInput.safeParse({ taskId: id(1), expectedRevision: 3 }))).toEqual([{ path: 'parentTaskId', code: 'invalid_type' }]);
    expect(issuesOf(SetTaskParentInput.safeParse({ taskId: id(1), expectedRevision: 3, parentTaskId: 'TASK-2' }))).toEqual([
      { path: 'parentTaskId', code: 'invalid_format' },
    ]);
    expect(SetTaskParentResponse.parse({ id: id(1), ref: 'TASK-1', parentTaskId: null, revision: 4 }).parentTaskId).toBeNull();
  });

  it('[contracts:move-reparent] isDefault is required on each status of the hierarchy', () => {
    const status = { id: id(20), name: 'To do', color: 'gray', group: 'not_started' };

    expect(HierarchyStatus.parse({ ...status, isDefault: true }).isDefault).toBe(true);
    expect(issuesOf(HierarchyStatus.safeParse(status))).toEqual([{ path: 'isDefault', code: 'invalid_type' }]);
    const hierarchy = { spaces: [{ id: id(30), name: 'Space', folders: [], lists: [{ id: LIST, name: 'List', openCount: 0, statuses: [status] }] }] };
    expect(HierarchyOutput.safeParse(hierarchy).success).toBe(false);
  });
});
