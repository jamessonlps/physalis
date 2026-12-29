import { describe, expect, it } from 'vitest';
import {
  ArchiveDocResponse,
  DeleteDocResponse,
  DOC_ARCHIVED_CODE,
  DOC_OPERATIONS,
  DOC_OPS_QUEUE,
  DocOpsPayload,
  JOB_PAYLOAD_VERSION,
  ListTrashOutput,
  PurgeTrashedDocResponse,
  RestoreDocFromTrashResponse,
  TRASH_ERROR_CODES,
  TrashedDoc,
  TrashItem,
} from './index.ts';

const id = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;

function issuesOf(result: { success: boolean; error?: { issues: readonly { path: PropertyKey[]; code: string }[] } }) {
  expect(result.success).toBe(false);
  return (result.error?.issues ?? []).map((issue) => ({ path: issue.path.map(String).join('.'), code: issue.code }));
}

const trashedDoc = {
  kind: 'doc',
  doc: { id: id(7), ref: 'DOC-7', title: 'Plan for the quarter' },
  deletedAt: '2026-11-27T10:00:00.000Z',
  deletedByActorId: id(50),
  purgeAt: '2026-12-27T10:00:00.000Z',
  daysLeft: 30,
  origin: { location: { kind: 'folder', id: id(30) }, spaceName: 'Space', folderName: 'Folder', listName: null, available: true },
  archived: false,
};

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
const trashedTask = {
  kind: 'task',
  task: summary,
  deletedAt: '2026-11-26T10:00:00.000Z',
  deletedByActorId: id(50),
  purgeAt: '2026-12-26T10:00:00.000Z',
  daysLeft: 29,
  origin: { listId: id(900), listName: 'List', folderName: null, spaceName: 'Space', available: true },
  subtaskCount: 0,
};

describe('[contracts:doc-archive-trash] archiving and the trash of docs', () => {
  it('[contracts:doc-archive-trash] the four new operations enter DOC_OPERATIONS, after the old ones, and the codes are the ones of the brief', () => {
    expect(DOC_OPERATIONS.slice(5, 9)).toEqual(['archive_doc', 'delete_doc', 'restore_doc_from_trash', 'purge_doc']);
    expect(DOC_OPERATIONS.slice(0, 5)).toEqual(['create_doc', 'rename_doc', 'append_to_doc', 'edit_doc', 'restore_doc']);
    expect(DOC_ARCHIVED_CODE).toBe('doc_archived');
    expect(TRASH_ERROR_CODES.notInTrash).toBe('not_in_trash');
    expect(TRASH_ERROR_CODES.locationArchived).toBe('location_archived');
  });

  it('[contracts:doc-archive-trash] the responses of archive, delete, restore from the trash and purge carry the identity and refuse a doc ref of a task or the first revision', () => {
    const base = { id: id(7), ref: 'DOC-7', revision: 2 };
    expect(ArchiveDocResponse.parse({ ...base, archivedAt: '2026-11-27T10:00:00.000Z' })).toEqual({ ...base, archivedAt: '2026-11-27T10:00:00.000Z' });
    expect(DeleteDocResponse.parse({ ...base, deletedAt: '2026-11-27T10:00:00.000Z' })).toEqual({ ...base, deletedAt: '2026-11-27T10:00:00.000Z' });
    expect(RestoreDocFromTrashResponse.parse(base)).toEqual(base);
    expect(PurgeTrashedDocResponse.parse({ id: id(7), ref: 'DOC-7' })).toEqual({ id: id(7), ref: 'DOC-7' });
    expect(issuesOf(ArchiveDocResponse.safeParse({ ...base, revision: 1, archivedAt: '2026-11-27T10:00:00.000Z' }))).toEqual([{ path: 'revision', code: 'too_small' }]);
    expect(issuesOf(DeleteDocResponse.safeParse({ ...base }))).toEqual([{ path: 'deletedAt', code: 'invalid_type' }]);
    expect(issuesOf(RestoreDocFromTrashResponse.safeParse({ ...base, ref: 'TASK-7' }))).toEqual([{ path: 'ref', code: 'invalid_format' }]);
    expect(issuesOf(PurgeTrashedDocResponse.safeParse({ id: 'DOC-7', ref: 'DOC-7' }))).toEqual([{ path: 'id', code: 'invalid_format' }]);
  });

  it('[contracts:doc-archive-trash] the trash doc has the identity, the title, the origin with the place names and the archived flag, with no optional field', () => {
    expect(TrashedDoc.parse(trashedDoc)).toEqual(trashedDoc);
    for (const field of ['doc', 'deletedAt', 'deletedByActorId', 'purgeAt', 'daysLeft', 'origin', 'archived']) {
      const rest = Object.fromEntries(Object.entries(trashedDoc).filter(([key]) => key !== field));
      expect(issuesOf(TrashedDoc.safeParse(rest))).toEqual([{ path: field, code: 'invalid_type' }]);
    }
    expect(issuesOf(TrashedDoc.safeParse({ ...trashedDoc, daysLeft: 31 }))).toEqual([{ path: 'daysLeft', code: 'too_big' }]);
    expect(issuesOf(TrashedDoc.safeParse({ ...trashedDoc, origin: { ...trashedDoc.origin, listName: undefined } }))).toEqual([{ path: 'origin.listName', code: 'invalid_type' }]);
    expect(issuesOf(TrashedDoc.safeParse({ ...trashedDoc, origin: { ...trashedDoc.origin, location: { kind: 'doc', id: id(30) } } }))).toEqual([
      { path: 'origin.location.kind', code: 'invalid_union' },
    ]);
  });

  it('[contracts:doc-archive-trash] the trash item is a union by kind: the task and the doc pass, a task without kind is refused', () => {
    expect(TrashItem.parse(trashedTask).kind).toBe('task');
    expect(TrashItem.parse(trashedDoc).kind).toBe('doc');
    const withoutKind = Object.fromEntries(Object.entries(trashedTask).filter(([key]) => key !== 'kind'));
    expect(TrashItem.safeParse(withoutKind).success).toBe(false);
    expect(TrashItem.safeParse({ ...trashedDoc, kind: 'task' }).success).toBe(false);
    expect(TrashItem.safeParse({ ...trashedTask, kind: 'doc' }).success).toBe(false);
    const page = ListTrashOutput.parse({ items: [trashedDoc, trashedTask], nextCursor: null, total: 2 });
    expect(page.items.map((item) => item.kind)).toEqual(['doc', 'task']);
    expect(ListTrashOutput.safeParse({ items: [withoutKind], nextCursor: null, total: 1 }).success).toBe(false);
  });

  it('[contracts:doc-archive-trash] the doc-ops payload takes a null operation (the doc left reading) and still refuses a missing one', () => {
    expect(DOC_OPS_QUEUE).toBe('doc-ops');
    const payload = { version: JOB_PAYLOAD_VERSION, workspaceId: id(5), docItemId: id(7), operationId: null };
    expect(DocOpsPayload.parse(payload)).toEqual(payload);
    expect(DocOpsPayload.safeParse({ ...payload, operationId: undefined }).success).toBe(false);
  });
});
