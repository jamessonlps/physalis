import { CONTRACT_VERSION, TaskId, type ValidationIssue } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { normalizeReorderTaskInput, planMove, REORDER_TASK_OPERATION, requestedGap, type ColumnTask } from './reorder-task.ts';
import { requestHash } from '../../../shared/domain/index.ts';

const TASK = TaskId.parse('019a0000-0000-7000-8000-000000002000');
const A = TaskId.parse('019a0000-0000-7000-8000-000000002001');
const B = TaskId.parse('019a0000-0000-7000-8000-000000002002');
const C = TaskId.parse('019a0000-0000-7000-8000-000000002003');
const D = TaskId.parse('019a0000-0000-7000-8000-000000002004');
const STATUS = '019a0000-0000-7000-8000-000000001101';

function reorder(overrides: Record<string, unknown> = {}) {
  return normalizeReorderTaskInput({ taskId: TASK, expectedRevision: 2, beforeTaskId: null, afterTaskId: null, ...overrides });
}

function issuesOf(fn: () => unknown): ValidationIssue[] {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainFailure && error.error.kind === 'validation') return error.error.issues;
    throw error;
  }
  throw new Error('should refuse');
}

function conflictOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainFailure && error.error.kind === 'conflict') return error.error.reason;
    throw error;
  }
  throw new Error('should refuse');
}

describe('[core:reorder-normalization] normalization of the reorder request', () => {
  it('[core:reorder-normalization] a missing status becomes null (keeps the current one); the rest passes through as it came', () => {
    expect(reorder()).toEqual({ taskId: TASK, expectedRevision: 2, statusId: null, beforeTaskId: null, afterTaskId: null });
    expect(reorder({ statusId: STATUS, beforeTaskId: A, afterTaskId: B })).toEqual({
      taskId: TASK,
      expectedRevision: 2,
      statusId: STATUS,
      beforeTaskId: A,
      afterTaskId: B,
    });
  });

  it('[core:reorder-normalization] the task cannot be its own neighbor, on either side', () => {
    expect(issuesOf(() => reorder({ beforeTaskId: TASK }))).toEqual([{ path: ['beforeTaskId'], code: 'neighbor_is_task' }]);
    expect(issuesOf(() => reorder({ afterTaskId: TASK }))).toEqual([{ path: ['afterTaskId'], code: 'neighbor_is_task' }]);
    expect(issuesOf(() => reorder({ beforeTaskId: TASK, afterTaskId: TASK }))).toEqual([
      { path: ['beforeTaskId'], code: 'neighbor_is_task' },
      { path: ['afterTaskId'], code: 'neighbor_is_task' },
    ]);
  });

  it('[core:reorder-normalization] before equal to after is refused on the afterTaskId path', () => {
    expect(issuesOf(() => reorder({ beforeTaskId: A, afterTaskId: A }))).toEqual([{ path: ['afterTaskId'], code: 'same_neighbor' }]);
  });

  it('[core:reorder-normalization] invalid ids and a revision out of range are validation with the path, without the value', () => {
    const issues = issuesOf(() => reorder({ taskId: 'TASK-1', statusId: 'todo', beforeTaskId: 'x', afterTaskId: 7, expectedRevision: 0 }));
    expect(issues.map((issue) => issue.path)).toEqual([['taskId'], ['expectedRevision'], ['statusId'], ['beforeTaskId'], ['afterTaskId']]);
    expect(JSON.stringify(issues)).not.toContain('todo');
    expect(issuesOf(() => reorder({ beforeTaskId: undefined })).map((issue) => issue.path)).toEqual([['beforeTaskId']]);
  });

  it('[core:reorder-normalization] the request hash carries the operation and the contract version; a missing status and different neighbors change the hash', () => {
    const base = reorder();
    expect(REORDER_TASK_OPERATION).toBe('reorder_task');
    expect(requestHash(REORDER_TASK_OPERATION, base)).toBe(requestHash(REORDER_TASK_OPERATION, reorder()));
    expect(requestHash(REORDER_TASK_OPERATION, base)).not.toBe(requestHash(REORDER_TASK_OPERATION, base, CONTRACT_VERSION + 1));
    expect(requestHash(REORDER_TASK_OPERATION, base)).not.toBe(requestHash(REORDER_TASK_OPERATION, reorder({ statusId: STATUS })));
    expect(requestHash(REORDER_TASK_OPERATION, base)).not.toBe(requestHash(REORDER_TASK_OPERATION, reorder({ beforeTaskId: A })));
  });
});

const column: ColumnTask[] = [
  { id: A, position: 'a0' },
  { id: B, position: 'a1' },
  { id: C, position: 'a2' },
];

describe('gaps in the requested column', () => {
  it('with before, right after it; with only after, right before it; with neither, at the end', () => {
    expect(requestedGap(column, { beforeTaskId: A, afterTaskId: null })).toBe(1);
    expect(requestedGap(column, { beforeTaskId: C, afterTaskId: null })).toBe(3);
    expect(requestedGap(column, { beforeTaskId: null, afterTaskId: A })).toBe(0);
    expect(requestedGap(column, { beforeTaskId: null, afterTaskId: C })).toBe(2);
    expect(requestedGap(column, { beforeTaskId: null, afterTaskId: null })).toBe(3);
    expect(requestedGap([], { beforeTaskId: null, afterTaskId: null })).toBe(0);
  });

  it('with both, the before rule applies, even if another task came in between them', () => {
    expect(requestedGap(column, { beforeTaskId: A, afterTaskId: B })).toBe(1);
    expect(requestedGap(column, { beforeTaskId: A, afterTaskId: C })).toBe(1);
  });

  it('a neighbor outside the column, on either side, or before coming after after, is conflict order', () => {
    expect(conflictOf(() => requestedGap(column, { beforeTaskId: D, afterTaskId: null }))).toBe('order');
    expect(conflictOf(() => requestedGap(column, { beforeTaskId: null, afterTaskId: D }))).toBe('order');
    expect(conflictOf(() => requestedGap(column, { beforeTaskId: A, afterTaskId: D }))).toBe('order');
    expect(conflictOf(() => requestedGap(column, { beforeTaskId: C, afterTaskId: A }))).toBe('order');
  });
});

describe('plan of the move', () => {
  const withTask: ColumnTask[] = [
    { id: A, position: 'a0' },
    { id: TASK, position: 'a1' },
    { id: B, position: 'a2' },
  ];

  it('dropping it in the same place changes nothing, whatever way the gap is pointed at', () => {
    for (const request of [
      { beforeTaskId: A, afterTaskId: null },
      { beforeTaskId: null, afterTaskId: B },
      { beforeTaskId: A, afterTaskId: B },
    ]) {
      expect(planMove(withTask, TASK, request)).toEqual({ unchanged: true, lower: 'a0', upper: 'a2' });
    }
  });

  it('moving to another gap in the same column gives the positions of the effective neighbors, with null at the edges', () => {
    expect(planMove(withTask, TASK, { beforeTaskId: null, afterTaskId: A })).toEqual({ unchanged: false, lower: null, upper: 'a0' });
    expect(planMove(withTask, TASK, { beforeTaskId: B, afterTaskId: null })).toEqual({ unchanged: false, lower: 'a2', upper: null });
    expect(planMove(withTask, TASK, { beforeTaskId: null, afterTaskId: null })).toEqual({ unchanged: false, lower: 'a2', upper: null });
  });

  it('a task coming from another status is never in the same place, nor in an empty column', () => {
    expect(planMove(column, TASK, { beforeTaskId: A, afterTaskId: B })).toEqual({ unchanged: false, lower: 'a0', upper: 'a1' });
    expect(planMove([], TASK, { beforeTaskId: null, afterTaskId: null })).toEqual({ unchanged: false, lower: null, upper: null });
  });

  it('the task itself in the column does not serve as a neighbor: pointing outside the column is conflict order', () => {
    expect(conflictOf(() => planMove(withTask, TASK, { beforeTaskId: C, afterTaskId: null }))).toBe('order');
  });
});
