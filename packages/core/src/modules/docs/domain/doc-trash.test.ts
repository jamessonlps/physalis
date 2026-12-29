import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { mergeTrashPage, trashDaysLeft, trashPurgeAt, type TrashKey } from '../../tasks/domain/trash.ts';
import { docTrashDaysLeft, docTrashPurgeCutoff, planArchiveDoc, planDeleteDoc, planPurgeTrashedDoc, planRestoreDocFromTrash, type DocLifecycleRow } from './doc-trash.ts';

function errorOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error instanceof DomainFailure ? error.error : error;
  }
  throw new Error('should refuse');
}

const AT = new Date('2026-11-27T10:00:00.000Z');
const ACTIVE: DocLifecycleRow = { archivedAt: null, deletedAt: null, expired: false };
const ARCHIVED: DocLifecycleRow = { archivedAt: AT, deletedAt: null, expired: false };
const TRASHED: DocLifecycleRow = { archivedAt: null, deletedAt: AT, expired: false };
const TRASHED_ARCHIVED: DocLifecycleRow = { archivedAt: AT, deletedAt: AT, expired: false };
const EXPIRED: DocLifecycleRow = { archivedAt: null, deletedAt: AT, expired: true };

const NOT_FOUND = { kind: 'not_found', resource: 'doc' };
const refusal = (code: string) => ({ kind: 'validation', issues: [{ path: ['doc'], code }] });

describe('[core:doc-trash-rules] the refusals of archiving and of the doc trash', () => {
  it('[core:doc-trash-rules] archiving: the active doc goes on; the archived one is doc_archived; the one in the trash and the missing one are not_found', () => {
    expect(planArchiveDoc(ACTIVE)).toBe(ACTIVE);
    expect(errorOf(() => planArchiveDoc(ARCHIVED))).toEqual(refusal('doc_archived'));
    expect(errorOf(() => planArchiveDoc(TRASHED))).toEqual(NOT_FOUND);
    expect(errorOf(() => planArchiveDoc(undefined))).toEqual(NOT_FOUND);
  });

  it('[core:doc-trash-rules] deleting: the active and the archived doc go on; the one in the trash and the missing one are not_found', () => {
    expect(planDeleteDoc(ACTIVE)).toBe(ACTIVE);
    expect(planDeleteDoc(ARCHIVED)).toBe(ARCHIVED);
    expect(errorOf(() => planDeleteDoc(TRASHED_ARCHIVED))).toEqual(NOT_FOUND);
    expect(errorOf(() => planDeleteDoc(undefined))).toEqual(NOT_FOUND);
  });

  it('[core:doc-trash-rules] restoring from the trash: only the doc in the trash within the 30 days and with the location active; otherwise not_in_trash or location_archived', () => {
    expect(planRestoreDocFromTrash(TRASHED, true)).toEqual(TRASHED);
    expect(planRestoreDocFromTrash(TRASHED_ARCHIVED, true).archivedAt).toEqual(AT);
    expect(errorOf(() => planRestoreDocFromTrash(ACTIVE, true))).toEqual(refusal('not_in_trash'));
    expect(errorOf(() => planRestoreDocFromTrash(ARCHIVED, true))).toEqual(refusal('not_in_trash'));
    expect(errorOf(() => planRestoreDocFromTrash(EXPIRED, true))).toEqual(refusal('not_in_trash'));
    expect(errorOf(() => planRestoreDocFromTrash(TRASHED, false))).toEqual(refusal('location_archived'));
    expect(errorOf(() => planRestoreDocFromTrash(undefined, true))).toEqual(NOT_FOUND);
  });

  it('[core:doc-trash-rules] deleting for good: the doc in the trash, the expired one too; out of it, not_in_trash; the missing one, not_found', () => {
    expect(planPurgeTrashedDoc(TRASHED)).toBe(TRASHED);
    expect(planPurgeTrashedDoc(EXPIRED)).toBe(EXPIRED);
    expect(errorOf(() => planPurgeTrashedDoc(ACTIVE))).toEqual(refusal('not_in_trash'));
    expect(errorOf(() => planPurgeTrashedDoc(ARCHIVED))).toEqual(refusal('not_in_trash'));
    expect(errorOf(() => planPurgeTrashedDoc(undefined))).toEqual(NOT_FOUND);
  });

  it('[core:doc-trash-rules] the doc enters the trash order by the deletion instant and the id, mixed with the tasks, and the page cut says whether there is more', () => {
    const key = (kind: 'task' | 'doc', id: string, deletedStamp: string): TrashKey => ({ kind, id, deletedStamp });
    const tasks = [key('task', 'b', '2026-11-27T10:00:00.000300Z'), key('task', 'a', '2026-11-27T10:00:00.000100Z')];
    const docs = [key('doc', 'c', '2026-11-27T10:00:00.000200Z'), key('doc', 'd', '2026-11-27T10:00:00.000100Z')];

    const all = mergeTrashPage(tasks, docs, 10);
    expect(all.page.map((item) => `${item.kind}:${item.id}`)).toEqual(['task:b', 'doc:c', 'doc:d', 'task:a']);
    expect(all.hasMore).toBe(false);
    const cut = mergeTrashPage(tasks, docs, 2);
    expect(cut.page.map((item) => item.id)).toEqual(['b', 'c']);
    expect(cut.hasMore).toBe(true);
    expect(mergeTrashPage([key('task', 'x', '2026-11-27T10:00:00.000000Z')], [key('doc', 'x', '2026-11-27T10:00:00.000000Z')], 5).page).toHaveLength(2);
    expect(mergeTrashPage([], [], 5)).toEqual({ page: [], hasMore: false });
    const reversed = mergeTrashPage([...docs].reverse(), [...tasks].reverse(), 10);
    expect(reversed.page.map((item) => `${item.kind}:${item.id}`)).toEqual(['task:b', 'doc:c', 'doc:d', 'task:a']);
    const tie = '2026-11-27T10:00:00.000000Z';
    expect(mergeTrashPage([key('task', 'p', tie), key('task', 'r', tie)], [key('doc', 'q', tie)], 5).page.map((item) => item.id)).toEqual(['r', 'q', 'p']);
  });

  it('[core:doc-trash-rules] the doc in the trash has the same days left and purge instant as the task, and the doc purge cuts at 30 days', () => {
    const now = new Date('2026-12-07T10:00:00.000Z');
    expect(trashDaysLeft(AT, now)).toBe(20);
    expect(trashPurgeAt(AT).toISOString()).toBe('2026-12-27T10:00:00.000Z');
    expect(docTrashPurgeCutoff(now).toISOString()).toBe('2026-11-07T10:00:00.000Z');
  });

  it('[core:agent-doc-list-states] the days left of a doc in the trash: rounded up, from 30 down to 0, never below', () => {
    const deletedAt = new Date('2026-11-27T10:00:00.000Z');
    expect(docTrashDaysLeft(deletedAt, deletedAt)).toBe(30);
    expect(docTrashDaysLeft(deletedAt, new Date('2026-11-28T09:00:00.000Z'))).toBe(30);
    expect(docTrashDaysLeft(deletedAt, new Date('2026-12-26T10:00:00.000Z'))).toBe(1);
    expect(docTrashDaysLeft(deletedAt, new Date('2026-12-27T10:00:00.000Z'))).toBe(0);
    expect(docTrashDaysLeft(deletedAt, new Date('2027-01-27T10:00:00.000Z'))).toBe(0);
    expect(docTrashDaysLeft(deletedAt, new Date('2026-11-01T10:00:00.000Z'))).toBe(30);
  });
});
