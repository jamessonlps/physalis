import { describe, expect, it } from 'vitest';
import {
  DeleteTaskInput,
  DeleteTaskResponse,
  JobPayloadBase,
  ListTrashInput,
  ListTrashOutput,
  PurgeTrashedTaskResponse,
  RestoreFromTrashResponse,
  TRASH_ERROR_CODES,
  TRASH_PURGE_QUEUE,
  TRASH_RETENTION_DAYS,
  TrashedTask,
  TrashPurgePayload,
} from './index.ts';

const id = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;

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
const trashed = {
  kind: 'task',
  task: summary,
  deletedAt: '2026-11-16T10:00:00.000Z',
  deletedByActorId: id(50),
  purgeAt: '2026-12-16T10:00:00.000Z',
  daysLeft: 30,
  origin: { listId: id(900), listName: 'List', folderName: null, spaceName: 'Space', available: true },
  subtaskCount: 2,
};
const ref = { id: id(1), ref: 'TASK-1', parentTaskId: null, revision: 2 };

describe('[contracts:trash] trash contracts', () => {
  it('[contracts:trash] retention is 30 days and the validation codes are the expected ones (the three trash ones and the import one)', () => {
    expect(TRASH_RETENTION_DAYS).toBe(30);
    expect(TRASH_ERROR_CODES).toEqual({
      notInTrash: 'not_in_trash',
      listGone: 'list_gone',
      parentInTrash: 'parent_in_trash',
      sourceInTrash: 'source_in_trash',
      locationArchived: 'location_archived',
    });
  });

  it('[contracts:trash] deleting requires the expected revision, an integer and positive', () => {
    expect(DeleteTaskInput.parse({ expectedRevision: 3 })).toEqual({ expectedRevision: 3 });
    expect(issuesOf(DeleteTaskInput.safeParse({}))).toEqual([{ path: 'expectedRevision', code: 'invalid_type' }]);
    expect(issuesOf(DeleteTaskInput.safeParse({ expectedRevision: 0 }))).toEqual([{ path: 'expectedRevision', code: 'too_small' }]);
    expect(issuesOf(DeleteTaskInput.safeParse({ expectedRevision: 1.5 }))).toEqual([{ path: 'expectedRevision', code: 'invalid_type' }]);
  });

  it('[contracts:trash] the delete and restore responses carry the tasks with the new revision (starting at 2), at least one', () => {
    const deleted = DeleteTaskResponse.parse({ deletedAt: '2026-11-16T10:00:00.000Z', deleted: [ref, { ...ref, id: id(2), ref: 'TASK-2', parentTaskId: id(1) }] });
    expect(deleted.deleted).toHaveLength(2);
    expect(RestoreFromTrashResponse.parse({ restored: [ref] }).restored[0]?.revision).toBe(2);

    expect(issuesOf(DeleteTaskResponse.safeParse({ deletedAt: '2026-11-16T10:00:00.000Z', deleted: [] }))).toEqual([{ path: 'deleted', code: 'too_small' }]);
    expect(issuesOf(DeleteTaskResponse.safeParse({ deleted: [ref] }))).toEqual([{ path: 'deletedAt', code: 'invalid_type' }]);
    expect(issuesOf(RestoreFromTrashResponse.safeParse({ restored: [{ ...ref, revision: 1 }] }))).toEqual([{ path: 'restored.0.revision', code: 'too_small' }]);
    expect(issuesOf(RestoreFromTrashResponse.safeParse({ restored: [] }))).toEqual([{ path: 'restored', code: 'too_small' }]);
  });

  it('[contracts:trash] permanent deletion returns only the id and the ref, at least one task', () => {
    expect(PurgeTrashedTaskResponse.parse({ purged: [{ id: id(1), ref: 'TASK-1' }] }).purged).toEqual([{ id: id(1), ref: 'TASK-1' }]);
    expect(issuesOf(PurgeTrashedTaskResponse.safeParse({ purged: [] }))).toEqual([{ path: 'purged', code: 'too_small' }]);
    expect(issuesOf(PurgeTrashedTaskResponse.safeParse({ purged: [{ id: id(1), ref: 'task' }] }))).toEqual([{ path: 'purged.0.ref', code: 'invalid_format' }]);
  });

  it('[contracts:trash] the list applies the default limit of 50, accepts up to 100 and refuses an empty cursor', () => {
    expect(ListTrashInput.parse({})).toEqual({ limit: 50 });
    expect(ListTrashInput.parse({ limit: 100, cursor: 'abc' })).toEqual({ limit: 100, cursor: 'abc' });
    expect(issuesOf(ListTrashInput.safeParse({ limit: 0 }))).toEqual([{ path: 'limit', code: 'too_small' }]);
    expect(issuesOf(ListTrashInput.safeParse({ limit: 101 }))).toEqual([{ path: 'limit', code: 'too_big' }]);
    expect(issuesOf(ListTrashInput.safeParse({ cursor: '' }))).toEqual([{ path: 'cursor', code: 'too_small' }]);
  });

  it('[contracts:trash] the trash task has no optional field, the days left go from 0 to 30 and the origin says whether it can be restored', () => {
    expect(TrashedTask.parse(trashed).origin.available).toBe(true);
    expect(TrashedTask.parse({ ...trashed, daysLeft: 0 }).daysLeft).toBe(0);
    for (const field of ['task', 'deletedAt', 'deletedByActorId', 'purgeAt', 'daysLeft', 'origin', 'subtaskCount']) {
      const rest = Object.fromEntries(Object.entries(trashed).filter(([key]) => key !== field));
      expect(issuesOf(TrashedTask.safeParse(rest))).toEqual([{ path: field, code: 'invalid_type' }]);
    }
    expect(issuesOf(TrashedTask.safeParse({ ...trashed, daysLeft: 31 }))).toEqual([{ path: 'daysLeft', code: 'too_big' }]);
    expect(issuesOf(TrashedTask.safeParse({ ...trashed, daysLeft: -1 }))).toEqual([{ path: 'daysLeft', code: 'too_small' }]);
    expect(issuesOf(TrashedTask.safeParse({ ...trashed, origin: { ...trashed.origin, available: undefined } }))).toEqual([{ path: 'origin.available', code: 'invalid_type' }]);
  });

  it('[contracts:trash] the page carries items, cursor (or null) and the total', () => {
    expect(ListTrashOutput.parse({ items: [trashed], nextCursor: null, total: 1 }).total).toBe(1);
    expect(issuesOf(ListTrashOutput.safeParse({ items: [], nextCursor: null }))).toEqual([{ path: 'total', code: 'invalid_type' }]);
    expect(issuesOf(ListTrashOutput.safeParse({ items: [], total: 0 }))).toEqual([{ path: 'nextCursor', code: 'invalid_type' }]);
  });

  it('[contracts:trash] the purge queue is trash-purge, with the strict base payload (version and workspace)', () => {
    expect(TRASH_PURGE_QUEUE).toBe('trash-purge');
    const payload = { version: 1, workspaceId: id(5) };
    expect(TrashPurgePayload.parse(payload)).toEqual(payload);
    expect(JobPayloadBase.parse(payload)).toEqual(payload);
    expect(TrashPurgePayload.safeParse({ ...payload, itemId: id(1) }).success).toBe(false);
    expect(TrashPurgePayload.safeParse({ version: 2, workspaceId: id(5) }).success).toBe(false);
  });
});
