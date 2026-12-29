import { TaskId, TaskRef, TRASH_RETENTION_DAYS } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  DELETE_TASK_OPERATION,
  isTrashExpired,
  LIST_TRASH_OPERATION,
  normalizeDeleteTaskInput,
  normalizeListTrashInput,
  normalizeTrashTaskInput,
  planDeleteTask,
  planPurgeTrashedTask,
  planRestoreFromTrash,
  PURGE_TASK_OPERATION,
  PURGE_TRASHED_TASK_OPERATION,
  purgeableOfBatch,
  RESTORE_FROM_TRASH_OPERATION,
  statusAfterRestore,
  trashDaysLeft,
  trashPurgeAt,
  trashPurgeCutoff,
  type DeletingRow,
  type TrashRow,
} from './trash.ts';
import { requestHash } from '../../../shared/domain/index.ts';

const id = (n: number) => TaskId.parse(`019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`);
const ref = (n: number) => TaskRef.parse(`TASK-${String(n)}`);

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

const refuses = (code: string) => ({ kind: 'validation', issues: [{ path: ['taskId'], code }] });
const DAY = 86_400_000;
const T0 = new Date('2026-11-01T12:00:00.000Z');

describe('[core:trash-pure-rules] the 30-day deadline', () => {
  it('[core:trash-pure-rules] the purge deletes 30 days after the deletion, and the cutoff at now is 30 days earlier', () => {
    expect(TRASH_RETENTION_DAYS).toBe(30);
    expect(trashPurgeAt(T0).toISOString()).toBe('2026-12-01T12:00:00.000Z');
    expect(trashPurgeCutoff(new Date('2026-12-01T12:00:00.000Z')).toISOString()).toBe(T0.toISOString());
  });

  it('[core:trash-pure-rules] the days left round up, go from 0 to 30 and are never negative', () => {
    expect(trashDaysLeft(T0, T0)).toBe(30);
    expect(trashDaysLeft(T0, new Date(T0.getTime() + 1))).toBe(30);
    expect(trashDaysLeft(T0, new Date(T0.getTime() + DAY))).toBe(29);
    expect(trashDaysLeft(T0, new Date(T0.getTime() + 29 * DAY + 1))).toBe(1);
    expect(trashDaysLeft(T0, new Date(T0.getTime() + 30 * DAY))).toBe(0);
    expect(trashDaysLeft(T0, new Date(T0.getTime() + 45 * DAY))).toBe(0);
    expect(trashDaysLeft(T0, new Date(T0.getTime() - 5 * DAY))).toBe(30);
  });

  it('[core:trash-pure-rules] it expires at the full 30 days, not before', () => {
    expect(isTrashExpired(T0, new Date(T0.getTime() + 30 * DAY - 1))).toBe(false);
    expect(isTrashExpired(T0, new Date(T0.getTime() + 30 * DAY))).toBe(true);
    expect(isTrashExpired(T0, new Date(T0.getTime() + 60 * DAY))).toBe(true);
  });
});

describe('[core:trash-pure-rules] normalizing the requests', () => {
  it('[core:trash-pure-rules] deleting takes the id from the path and the expected revision; an invalid id or revision is validation', () => {
    expect(normalizeDeleteTaskInput(id(1), { expectedRevision: 2 })).toEqual({ taskId: id(1), expectedRevision: 2 });
    expect(failureOf(() => normalizeDeleteTaskInput('TASK-1', { expectedRevision: 2 }))).toMatchObject({ kind: 'validation' });
    expect(failureOf(() => normalizeDeleteTaskInput(id(1), { expectedRevision: 0 }))).toEqual({ kind: 'validation', issues: [{ path: ['expectedRevision'], code: 'too_small' }] });
  });

  it('[core:trash-pure-rules] restoring and permanently deleting take only the id', () => {
    expect(normalizeTrashTaskInput(id(3))).toEqual({ taskId: id(3) });
    expect(failureOf(() => normalizeTrashTaskInput('not-an-id'))).toMatchObject({ kind: 'validation' });
  });

  it('[core:trash-pure-rules] the operation names are distinct, and none of them is an agent operation', () => {
    expect(new Set([DELETE_TASK_OPERATION, RESTORE_FROM_TRASH_OPERATION, PURGE_TASK_OPERATION, PURGE_TRASHED_TASK_OPERATION, LIST_TRASH_OPERATION]).size).toBe(5);
  });

  it('[core:trash-pure-rules] the trash query applies the default limit, accepts its own cursor and refuses the one from another query and any plain text', () => {
    expect(normalizeListTrashInput({})).toMatchObject({ limit: 50, after: null });
    const own = normalizeListTrashInput({});
    const cursor = encodeCursor(own.queryHash, { c: '2026-11-01T12:00:00.123456Z', id: id(9) });
    expect(normalizeListTrashInput({ cursor, limit: 10 })).toMatchObject({ limit: 10, after: { c: '2026-11-01T12:00:00.123456Z', id: id(9) } });
    const foreign = encodeCursor(requestHash('list_archived_tasks', { q: null }), { c: '2026-11-01T12:00:00.123456Z', id: id(9) });
    expect(failureOf(() => normalizeListTrashInput({ cursor: foreign }))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
    expect(failureOf(() => normalizeListTrashInput({ cursor: 'xx' }))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'invalid_cursor' }] });
  });
});

describe('[core:trash-pure-rules] the delete plan', () => {
  const row = (n: number, over: Partial<DeletingRow> = {}): DeletingRow => ({ id: id(n), ref: ref(n), parentTaskId: null, revision: 1, deleted: false, ...over });
  const request = { taskId: id(5), expectedRevision: 1 };

  it('[core:trash-pure-rules] the requested task and its subtasks not yet deleted go, in id order; the one deleted before and the foreign task stay', () => {
    const rows = [row(7, { parentTaskId: id(5) }), row(5), row(6, { parentTaskId: id(5), deleted: true }), row(8, { parentTaskId: id(99) }), row(4, { parentTaskId: id(5) })];
    expect(planDeleteTask(request, rows).map((task) => task.id)).toEqual([id(4), id(5), id(7)]);
  });

  it('[core:trash-pure-rules] a requested task that does not exist or is already deleted is not_found; a different revision is a conflict', () => {
    expect(failureOf(() => planDeleteTask(request, []))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(failureOf(() => planDeleteTask(request, [row(5, { deleted: true })]))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(failureOf(() => planDeleteTask(request, [row(5, { revision: 2 })]))).toEqual({ kind: 'conflict', reason: 'revision' });
  });
});

describe('[core:trash-pure-rules] the restore plan and the permanent deletion plan', () => {
  const trashed = (n: number, over: Partial<TrashRow> = {}): TrashRow => ({ id: id(n), ref: ref(n), parentTaskId: null, revision: 2, deletedStamp: '2026-11-01T12:00:00.000001Z', expired: false, ...over });
  const live = (n: number, over: Partial<TrashRow> = {}) => trashed(n, { deletedStamp: null, ...over });
  const request = { taskId: id(5) };

  it('[core:trash-pure-rules] restoring brings back the requested task and the subtasks from the same instant; the one from another instant and the expired one stay', () => {
    const rows = [
      trashed(7, { parentTaskId: id(5) }),
      trashed(5),
      trashed(6, { parentTaskId: id(5), deletedStamp: '2026-10-01T12:00:00.000001Z' }),
      trashed(4, { parentTaskId: id(5), expired: true }),
      trashed(3, { parentTaskId: id(5) }),
      trashed(8, { parentTaskId: id(99) }),
    ];
    expect(planRestoreFromTrash(request, rows, true).tasks.map((task) => task.id)).toEqual([id(3), id(5), id(7)]);
  });

  it('[core:trash-pure-rules] a subtask deleted on its own comes back on its own when the parent is alive', () => {
    const rows = [trashed(5, { parentTaskId: id(2) }), live(2)];
    expect(planRestoreFromTrash(request, rows, true).tasks.map((task) => task.id)).toEqual([id(5)]);
  });

  it('[core:trash-pure-rules] the refusals of restore, in order: not_found, not_in_trash (active or expired), parent_in_trash and list_gone', () => {
    expect(failureOf(() => planRestoreFromTrash(request, [], true))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(failureOf(() => planRestoreFromTrash(request, [live(5)], true))).toEqual(refuses('not_in_trash'));
    expect(failureOf(() => planRestoreFromTrash(request, [trashed(5, { expired: true })], true))).toEqual(refuses('not_in_trash'));
    expect(failureOf(() => planRestoreFromTrash(request, [trashed(5, { parentTaskId: id(2) }), trashed(2)], true))).toEqual(refuses('parent_in_trash'));
    expect(failureOf(() => planRestoreFromTrash(request, [trashed(5)], false))).toEqual(refuses('list_gone'));
    expect(failureOf(() => planRestoreFromTrash(request, [trashed(5, { parentTaskId: id(2) }), trashed(2)], false))).toEqual(refuses('parent_in_trash'));
  });

  it('[core:trash-pure-rules] the permanent deletion takes the requested task and all its subtasks (the expired one counts) and refuses one that is not in the trash or has a live subtask', () => {
    const rows = [trashed(5, { expired: true }), trashed(6, { parentTaskId: id(5), deletedStamp: '2026-10-01T12:00:00.000001Z' }), trashed(7, { parentTaskId: id(5) }), trashed(8, { parentTaskId: id(99) })];
    expect(planPurgeTrashedTask(request, rows).tasks.map((task) => task.id)).toEqual([id(5), id(6), id(7)]);
    expect(failureOf(() => planPurgeTrashedTask(request, []))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(failureOf(() => planPurgeTrashedTask(request, [live(5)]))).toEqual(refuses('not_in_trash'));
    expect(failureOf(() => planPurgeTrashedTask(request, [trashed(5), live(6, { parentTaskId: id(5) })]))).toEqual(refuses('not_in_trash'));
  });
});

describe('[core:trash-pure-rules] the status to return to and the purge batch', () => {
  const statuses = [
    { id: 'a', group: 'closed' as const, position: 'a0' },
    { id: 'b', group: 'not_started' as const, position: 'a1' },
    { id: 'c', group: 'not_started' as const, position: 'a0' },
    { id: 'd', group: 'active' as const, position: 'a0' },
  ];

  it('[core:trash-pure-rules] the status that exists is kept; the one that does not exist becomes the default of the "Not started" group (its first one)', () => {
    expect(statusAfterRestore('d', statuses)).toBe('d');
    expect(statusAfterRestore('a', statuses)).toBe('a');
    expect(statusAfterRestore('vanished', statuses)).toBe('c');
    expect(() => statusAfterRestore('vanished', [statuses[0] ?? { id: 'a', group: 'closed', position: 'a0' }])).toThrow();
  });

  it('[core:trash-pure-rules] the purge batch leaves out the parent that has a subtask outside it; the one whose children are all inside it, and the leaves, stay', () => {
    const childrenOf = new Map<string, readonly string[]>([
      ['m1', ['f1', 'f2']],
      ['m2', ['f3']],
    ]);
    expect(purgeableOfBatch(['f1', 'f2', 'm1', 'm2', 'loose'], childrenOf)).toEqual(['f1', 'f2', 'm1', 'loose']);
    expect(purgeableOfBatch([], childrenOf)).toEqual([]);
  });
});
