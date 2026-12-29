import { describe, expect, it } from 'vitest';
import {
  ARCHIVE_TASKS_MAX,
  ArchivedTask,
  ArchiveTasksInput,
  ArchiveTasksResponse,
  ListArchivedTasksInput,
  ListArchivedTasksOutput,
  RESTORE_TASKS_MAX,
  RestoreTasksInput,
  RestoreTasksResponse,
  SEARCH_QUERY_MAX_LENGTH,
} from './index.ts';

const id = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const items = (count: number) => Array.from({ length: count }, (_, index) => ({ taskId: id(index + 1), expectedRevision: 1 }));

function issuesOf(result: { success: boolean; error?: { issues: readonly { path: PropertyKey[]; code: string }[] } }) {
  expect(result.success).toBe(false);
  return (result.error?.issues ?? []).map((issue) => ({ path: issue.path.map(String).join('.'), code: issue.code }));
}

const summary = {
  id: id(1),
  ref: 'TASK-1',
  title: 'Write the report',
  listId: id(900),
  parentTaskId: null,
  statusId: id(20),
  statusGroup: 'not_started',
  priority: null,
  taskType: 'task',
  startDate: null,
  dueDate: null,
  assigneeActorId: null,
  estimateMinutes: null,
  position: 'a0',
  revision: 3,
  updatedByActorId: id(50),
  updatedAt: '2026-11-16T10:00:00.000Z',
  subtasks: { total: 0, closed: 0 },
  tags: [],
  checklist: { total: 0, closed: 0 },
  fields: {},
  blockedBy: 0,
  blocking: 0,
};
const archived = { task: summary, archivedAt: '2026-11-16T10:00:00.000Z', archivedByActorId: id(50), subtaskCount: 2 };

describe('[contracts:archive-restore] archive and restore contracts', () => {
  it('[contracts:archive-restore] archive accepts 1 to 100 tasks; 0 and 101 are refused in tasks', () => {
    expect(ARCHIVE_TASKS_MAX).toBe(100);
    expect(ArchiveTasksInput.safeParse({ tasks: items(1) }).success).toBe(true);
    expect(ArchiveTasksInput.safeParse({ tasks: items(ARCHIVE_TASKS_MAX) }).success).toBe(true);

    expect(issuesOf(ArchiveTasksInput.safeParse({ tasks: [] }))).toEqual([{ path: 'tasks', code: 'too_small' }]);
    expect(issuesOf(ArchiveTasksInput.safeParse({ tasks: items(ARCHIVE_TASKS_MAX + 1) }))).toEqual([{ path: 'tasks', code: 'too_big' }]);
  });

  it('[contracts:archive-restore] the expected revision is required and positive; the id is a UUID', () => {
    expect(issuesOf(ArchiveTasksInput.safeParse({ tasks: [{ taskId: id(1) }] }))).toEqual([{ path: 'tasks.0.expectedRevision', code: 'invalid_type' }]);
    expect(issuesOf(ArchiveTasksInput.safeParse({ tasks: [{ taskId: id(1), expectedRevision: 0 }] }))).toEqual([
      { path: 'tasks.0.expectedRevision', code: 'too_small' },
    ]);
    expect(issuesOf(ArchiveTasksInput.safeParse({ tasks: [{ taskId: 'TASK-1', expectedRevision: 1 }] }))).toEqual([
      { path: 'tasks.0.taskId', code: 'invalid_format' },
    ]);
  });

  it('[contracts:archive-restore] restore accepts 1 to 100 ids, without a revision', () => {
    const ids = (count: number) => Array.from({ length: count }, (_, index) => id(index + 1));
    expect(RESTORE_TASKS_MAX).toBe(100);
    expect(RestoreTasksInput.safeParse({ taskIds: ids(1) }).success).toBe(true);
    expect(RestoreTasksInput.safeParse({ taskIds: ids(RESTORE_TASKS_MAX) }).success).toBe(true);

    expect(issuesOf(RestoreTasksInput.safeParse({ taskIds: [] }))).toEqual([{ path: 'taskIds', code: 'too_small' }]);
    expect(issuesOf(RestoreTasksInput.safeParse({ taskIds: ids(RESTORE_TASKS_MAX + 1) }))).toEqual([{ path: 'taskIds', code: 'too_big' }]);
    expect(issuesOf(RestoreTasksInput.safeParse({ taskIds: ['TASK-1'] }))).toEqual([{ path: 'taskIds.0', code: 'invalid_format' }]);
  });

  it('[contracts:archive-restore] the responses carry id, ref, parent and new revision (starting at 2)', () => {
    const task = { id: id(1), ref: 'TASK-1', parentTaskId: null, revision: 2 };
    expect(ArchiveTasksResponse.parse({ archived: [task] }).archived).toEqual([task]);
    expect(RestoreTasksResponse.parse({ restored: [{ ...task, parentTaskId: id(2) }] }).restored[0]?.parentTaskId).toBe(id(2));

    expect(issuesOf(ArchiveTasksResponse.safeParse({ archived: [{ ...task, revision: 1 }] }))).toEqual([{ path: 'archived.0.revision', code: 'too_small' }]);
    expect(issuesOf(RestoreTasksResponse.safeParse({ restored: [{ id: id(1), ref: 'TASK-1', revision: 2 }] }))).toEqual([
      { path: 'restored.0.parentTaskId', code: 'invalid_type' },
    ]);
  });

  it('[contracts:archive-restore] the archived list trims q, caps its size and applies the default limit', () => {
    expect(ListArchivedTasksInput.parse({})).toEqual({ limit: 50 });
    expect(ListArchivedTasksInput.parse({ q: '  receipt  ', limit: 100 })).toEqual({ q: 'receipt', limit: 100 });
    expect(ListArchivedTasksInput.parse({ q: 'x'.repeat(SEARCH_QUERY_MAX_LENGTH) }).q).toHaveLength(SEARCH_QUERY_MAX_LENGTH);

    expect(issuesOf(ListArchivedTasksInput.safeParse({ q: 'x'.repeat(SEARCH_QUERY_MAX_LENGTH + 1) }))).toEqual([{ path: 'q', code: 'too_big' }]);
    expect(issuesOf(ListArchivedTasksInput.safeParse({ limit: 0 }))).toEqual([{ path: 'limit', code: 'too_small' }]);
    expect(issuesOf(ListArchivedTasksInput.safeParse({ limit: 101 }))).toEqual([{ path: 'limit', code: 'too_big' }]);
    expect(issuesOf(ListArchivedTasksInput.safeParse({ cursor: '' }))).toEqual([{ path: 'cursor', code: 'too_small' }]);
  });

  it('[contracts:archive-restore] ArchivedTask has no optional field: all are required', () => {
    expect(ArchivedTask.parse(archived).subtaskCount).toBe(2);
    for (const field of ['task', 'archivedAt', 'archivedByActorId', 'subtaskCount']) {
      const rest = Object.fromEntries(Object.entries(archived).filter(([key]) => key !== field));
      expect(issuesOf(ArchivedTask.safeParse(rest))).toEqual([{ path: field, code: 'invalid_type' }]);
    }
    expect(issuesOf(ArchivedTask.safeParse({ ...archived, archivedByActorId: null }))).toEqual([{ path: 'archivedByActorId', code: 'invalid_type' }]);
    expect(issuesOf(ArchivedTask.safeParse({ ...archived, subtaskCount: -1 }))).toEqual([{ path: 'subtaskCount', code: 'too_small' }]);
  });

  it('[contracts:archive-restore] the page carries items, cursor (or null) and the total', () => {
    expect(ListArchivedTasksOutput.parse({ items: [archived], nextCursor: null, total: 1 }).total).toBe(1);
    expect(issuesOf(ListArchivedTasksOutput.safeParse({ items: [], nextCursor: null }))).toEqual([{ path: 'total', code: 'invalid_type' }]);
    expect(issuesOf(ListArchivedTasksOutput.safeParse({ items: [], total: 0 }))).toEqual([{ path: 'nextCursor', code: 'invalid_type' }]);
  });
});
