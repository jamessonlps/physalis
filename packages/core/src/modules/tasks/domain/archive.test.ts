import { TaskId, TaskRef, type DomainError } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import {
  ARCHIVE_TASK_OPERATION,
  LIST_ARCHIVED_TASKS_OPERATION,
  normalizeArchiveTasksInput,
  normalizeListArchivedInput,
  normalizeRestoreTasksInput,
  planArchiveTasks,
  planRestoreTasks,
  requestIndexOf,
  RESTORE_TASK_OPERATION,
  type ArchivingRow,
  type NormalizedArchiveTasks,
  type NormalizedRestoreTasks,
  type RestoringRow,
} from './archive.ts';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { ArchivedCursorKey, ListCursorKey } from './cursor.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { DUPLICATE_TASK } from './move-tasks.ts';
import { requestHash } from '../../../shared/domain/index.ts';

const uuid = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const task = (n: number) => TaskId.parse(uuid(n));
const ref = (n: number) => TaskRef.parse(`TASK-${String(n)}`);

function errorOf(fn: () => unknown): DomainError {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have thrown');
}

const STAMP = '2026-11-16T10:00:00.123456Z';
const OTHER_STAMP = '2026-11-15T09:00:00.000001Z';

function archivingRow(n: number, overrides: Partial<ArchivingRow> = {}): ArchivingRow {
  return { id: task(n), ref: ref(n), parentTaskId: null, revision: 1, archived: false, deleted: false, ...overrides };
}

function restoringRow(n: number, overrides: Partial<RestoringRow> = {}): RestoringRow {
  return { id: task(n), ref: ref(n), parentTaskId: null, revision: 2, archivedStamp: STAMP, deleted: false, ...overrides };
}

const archiveRequest = (ids: readonly number[]): NormalizedArchiveTasks => ({ tasks: ids.map((n) => ({ taskId: task(n), expectedRevision: 1 })) });
const restoreRequest = (ids: readonly number[]): NormalizedRestoreTasks => ({ taskIds: ids.map(task) });

function planArchive(rows: readonly ArchivingRow[], ids: readonly number[]) {
  return planArchiveTasks({ request: archiveRequest(ids), rows, indexOf: requestIndexOf(ids.map(task)) }).tasks.map((item) => item.id);
}

function planRestore(rows: readonly RestoringRow[], ids: readonly number[]) {
  return planRestoreTasks({ request: restoreRequest(ids), rows, indexOf: requestIndexOf(ids.map(task)) }).tasks.map((item) => item.id);
}

describe('[core:archive-validations] normalization and rules of archive and restore', () => {
  it('[core:archive-validations] archive normalizes: repeats with the same revision count once, in id order; the hash does not depend on the order', () => {
    const a = normalizeArchiveTasksInput({ tasks: [{ taskId: task(2), expectedRevision: 3 }, { taskId: task(1), expectedRevision: 1 }, { taskId: task(2), expectedRevision: 3 }] });
    const b = normalizeArchiveTasksInput({ tasks: [{ taskId: task(1), expectedRevision: 1 }, { taskId: task(2), expectedRevision: 3 }] });

    expect(a.tasks).toEqual([
      { taskId: task(1), expectedRevision: 1 },
      { taskId: task(2), expectedRevision: 3 },
    ]);
    expect(requestHash(ARCHIVE_TASK_OPERATION, a)).toBe(requestHash(ARCHIVE_TASK_OPERATION, b));
    expect(requestHash(ARCHIVE_TASK_OPERATION, a)).not.toBe(requestHash(RESTORE_TASK_OPERATION, a));
    expect(requestHash(ARCHIVE_TASK_OPERATION, normalizeArchiveTasksInput({ tasks: [{ taskId: task(1), expectedRevision: 2 }] }))).not.toBe(
      requestHash(ARCHIVE_TASK_OPERATION, normalizeArchiveTasksInput({ tasks: [{ taskId: task(1), expectedRevision: 1 }] })),
    );
  });

  it('[core:archive-validations] the same task with another revision is duplicate_task on repeat; a request outside the contract is validation on the field', () => {
    expect(
      errorOf(() => normalizeArchiveTasksInput({ tasks: [{ taskId: task(1), expectedRevision: 1 }, { taskId: task(2), expectedRevision: 1 }, { taskId: task(1), expectedRevision: 2 }] })),
    ).toEqual({ kind: 'validation', issues: [{ path: ['tasks', 2, 'taskId'], code: DUPLICATE_TASK }] });
    expect(errorOf(() => normalizeArchiveTasksInput({ tasks: [] }))).toEqual({ kind: 'validation', issues: [{ path: ['tasks'], code: 'too_small' }] });
  });

  it('[core:archive-validations] restore normalizes: repeats count once, in id order, with a stable hash', () => {
    const a = normalizeRestoreTasksInput({ taskIds: [task(3), task(1), task(3)] });

    expect(a.taskIds).toEqual([task(1), task(3)]);
    expect(requestHash(RESTORE_TASK_OPERATION, a)).toBe(requestHash(RESTORE_TASK_OPERATION, normalizeRestoreTasksInput({ taskIds: [task(1), task(3)] })));
    expect(errorOf(() => normalizeRestoreTasksInput({ taskIds: ['TASK-1'] }))).toEqual({ kind: 'validation', issues: [{ path: ['taskIds', '0'], code: 'invalid_format' }] });
  });

  it('[core:archive-validations] requestIndexOf stores the first position of each task in the request and refuses one that is not in it', () => {
    const indexOf = requestIndexOf([task(5), task(2), task(5)]);

    expect([indexOf(task(5)), indexOf(task(2))]).toEqual([0, 1]);
    expect(() => indexOf(task(9))).toThrow();
  });

  it('[core:archive-validations] archive: the root goes with its active subtasks; the one archived before and the deleted one stay out; the list comes out in id order', () => {
    const rows = [
      archivingRow(3, { parentTaskId: task(1) }),
      archivingRow(1),
      archivingRow(2, { parentTaskId: task(1), archived: true }),
      archivingRow(4, { parentTaskId: task(1), deleted: true }),
      archivingRow(5, { parentTaskId: task(1) }),
    ];

    expect(planArchive(rows, [1])).toEqual([task(1), task(3), task(5)]);
  });

  it('[core:archive-validations] archive: a requested subtask goes with its parent (only once); requested on its own, it goes on its own', () => {
    const together = [archivingRow(1), archivingRow(2, { parentTaskId: task(1) }), archivingRow(3, { parentTaskId: task(1) })];
    expect(planArchive(together, [1, 2])).toEqual([task(1), task(2), task(3)]);

    const alone = [archivingRow(2, { parentTaskId: task(1) })];
    expect(planArchive(alone, [2])).toEqual([task(2)]);
  });

  it('[core:archive-validations] archive: deleted or missing is not_found; archived is task_archived at each position of the request; a mismatched revision is a conflict', () => {
    expect(errorOf(() => planArchive([archivingRow(1), archivingRow(2, { deleted: true })], [1, 2]))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(errorOf(() => planArchive([archivingRow(1)], [1, 9]))).toEqual({ kind: 'not_found', resource: 'task' });

    const both = errorOf(() => planArchive([archivingRow(1, { archived: true }), archivingRow(2), archivingRow(3, { archived: true })], [3, 2, 1]));
    expect(both).toEqual({
      kind: 'validation',
      issues: [
        { path: ['tasks', 0, 'taskId'], code: 'task_archived' },
        { path: ['tasks', 2, 'taskId'], code: 'task_archived' },
      ],
    });

    expect(errorOf(() => planArchive([archivingRow(1, { revision: 4 })], [1]))).toEqual({ kind: 'conflict', reason: 'revision' });
    expect(errorOf(() => planArchive([archivingRow(1), archivingRow(2, { parentTaskId: task(1), revision: 7 })], [1, 2]))).toEqual({ kind: 'conflict', reason: 'revision' });
    expect(planArchive([archivingRow(1), archivingRow(2, { parentTaskId: task(1), revision: 7 })], [1])).toEqual([task(1), task(2)]);
  });

  it('[core:archive-validations] archive: not_found comes before task_archived, which comes before the revision conflict', () => {
    const rows = [archivingRow(1, { archived: true, revision: 9 }), archivingRow(2, { deleted: true })];
    expect(errorOf(() => planArchive(rows, [1, 2])).kind).toBe('not_found');
    expect(errorOf(() => planArchive([rows[0] ?? archivingRow(1)], [1])).kind).toBe('validation');
  });

  it('[core:archive-validations] restore: brings back the requested ones and the archived subtasks with the same stamp; the one archived before and the deleted one stay', () => {
    const rows = [
      restoringRow(1),
      restoringRow(2, { parentTaskId: task(1) }),
      restoringRow(3, { parentTaskId: task(1), archivedStamp: OTHER_STAMP }),
      restoringRow(4, { parentTaskId: task(1), deleted: true }),
      restoringRow(5, { parentTaskId: task(1), archivedStamp: null }),
      restoringRow(6, { parentTaskId: task(9) }),
    ];

    expect(planRestore(rows, [1])).toEqual([task(1), task(2)]);
  });

  it('[core:archive-validations] restore: a requested subtask together with its parent comes back only once; requested on its own, it comes back if the parent is active', () => {
    const together = [restoringRow(1), restoringRow(2, { parentTaskId: task(1) })];
    expect(planRestore(together, [2, 1])).toEqual([task(1), task(2)]);

    const aloneUnderActive = [restoringRow(2, { parentTaskId: task(1) }), restoringRow(1, { archivedStamp: null })];
    expect(planRestore(aloneUnderActive, [2])).toEqual([task(2)]);
  });

  it('[core:archive-validations] restore: deleted or missing is not_found; not archived is not_archived at each position of the request', () => {
    expect(errorOf(() => planRestore([restoringRow(1, { deleted: true })], [1]))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(errorOf(() => planRestore([restoringRow(1)], [1, 2]))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(errorOf(() => planRestore([restoringRow(1), restoringRow(2, { archivedStamp: null }), restoringRow(3, { archivedStamp: null })], [3, 2, 1]))).toEqual({
      kind: 'validation',
      issues: [
        { path: ['taskIds', 0], code: 'not_archived' },
        { path: ['taskIds', 1], code: 'not_archived' },
      ],
    });
  });

  it('[core:archive-validations] restore: a subtask whose parent is still archived, outside the request, is parent_still_archived; with the parent in the request it is accepted', () => {
    const rows = [restoringRow(1), restoringRow(2, { parentTaskId: task(1), archivedStamp: OTHER_STAMP })];

    expect(errorOf(() => planRestore(rows, [2]))).toEqual({ kind: 'validation', issues: [{ path: ['taskIds', 0], code: 'parent_still_archived' }] });
    expect(planRestore(rows, [2, 1])).toEqual([task(1), task(2)]);
    expect(planRestore([restoringRow(1, { archivedStamp: null }), restoringRow(2, { parentTaskId: task(1) })], [2])).toEqual([task(2)]);
  });
});

describe('[core:archived-cursor] archived-tasks query and cursor', () => {
  it('[core:archived-cursor] q is trimmed, in NFC, and becomes a search (exact ref and text with the wildcards escaped); without q, there is no search', () => {
    const decomposed = 're\u0301sume\u0301';
    const query = normalizeListArchivedInput({ q: `  ${decomposed}  ` });

    expect(query.search).toEqual({ exactRef: null, likeText: 'résumé' });
    expect(query.limit).toBe(50);
    expect(query.after).toBeNull();
    expect(normalizeListArchivedInput({ q: ' task-12 ' }).search).toEqual({ exactRef: 'TASK-12', likeText: 'task-12' });
    expect(normalizeListArchivedInput({ q: '100%_\\' }).search?.likeText).toBe('100\\%\\_\\\\');
    expect(normalizeListArchivedInput({ q: '   ' }).search).toBeNull();
    expect(normalizeListArchivedInput({ limit: 7 }).limit).toBe(7);
  });

  it('[core:archived-cursor] the hash depends only on the normalized q: spaces and NFC do not change it; another q does', () => {
    const base = normalizeListArchivedInput({ q: 'résumé' }).queryHash;

    expect(normalizeListArchivedInput({ q: '  re\u0301sume\u0301 ' }).queryHash).toBe(base);
    expect(normalizeListArchivedInput({ q: 'Résumé' }).queryHash).not.toBe(base);
    expect(normalizeListArchivedInput({}).queryHash).toBe(normalizeListArchivedInput({ q: '  ' }).queryHash);
    expect(normalizeListArchivedInput({}).queryHash).toBe(requestHash(LIST_ARCHIVED_TASKS_OPERATION, { q: null }));
  });

  it('[core:archived-cursor] q with NUL is invalid_character on q; a q that is too large is validation', () => {
    expect(errorOf(() => normalizeListArchivedInput({ q: 'a\u0000b' }))).toEqual({ kind: 'validation', issues: [{ path: ['q'], code: 'invalid_character' }] });
    expect(errorOf(() => normalizeListArchivedInput({ q: 'x'.repeat(201) }))).toEqual({ kind: 'validation', issues: [{ path: ['q'], code: 'too_big' }] });
  });

  it('[core:archived-cursor] the cursor key stores the microseconds and the id, and comes back the same on the next query', () => {
    const key = ArchivedCursorKey.parse({ c: STAMP, id: task(7) });
    const hash = normalizeListArchivedInput({ q: 'résumé' }).queryHash;
    const cursor = encodeCursor(hash, key);

    const next = normalizeListArchivedInput({ q: 'résumé', cursor, limit: 10 });

    expect(next.after).toEqual({ c: STAMP, id: task(7) });
    expect(next.after?.c).toBe('2026-11-16T10:00:00.123456Z');
    expect(ArchivedCursorKey.safeParse({ c: '2026-11-16T10:00:00.123Z', id: task(7) }).success).toBe(false);
    expect(ArchivedCursorKey.safeParse({ c: STAMP, id: task(7), extra: 1 }).success).toBe(false);
  });

  it('[core:archived-cursor] a cursor from another q is cursor_query_mismatch; text that is not a cursor and a key from another list are invalid_cursor', () => {
    const cursor = encodeCursor(normalizeListArchivedInput({ q: 'résumé' }).queryHash, ArchivedCursorKey.parse({ c: STAMP, id: task(7) }));
    const otherKind = encodeCursor(
      normalizeListArchivedInput({}).queryHash,
      ListCursorKey.parse({ s: 'manual', g: 0, sp: 'a0', si: uuid(1), tp: 'a0', id: task(7) }),
    );

    expect(errorOf(() => normalizeListArchivedInput({ q: 'other', cursor }))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
    expect(errorOf(() => normalizeListArchivedInput({ cursor }))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
    expect(errorOf(() => normalizeListArchivedInput({ cursor: 'not-a-cursor' }))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'invalid_cursor' }] });
    expect(errorOf(() => normalizeListArchivedInput({ cursor: otherKind }))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'invalid_cursor' }] });
  });
});
