import { describe, expect, it } from 'vitest';
import {
  BULK_SKIP_REASONS,
  BULK_UPDATE_TASKS_MAX,
  BulkChanges,
  bulkChangesIssues,
  BulkUpdateTasksInput,
  BulkUpdateTasksResponse,
  TAG_IDS_MAX,
  UndoBulkUpdateTasksInput,
  UndoBulkUpdateTasksResponse,
} from './index.ts';

const id = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const items = (count: number) => Array.from({ length: count }, (_, index) => ({ taskId: id(index + 1), expectedRevision: 1 }));
const steps = (count: number) => Array.from({ length: count }, (_, index) => ({ taskId: id(index + 1), revision: 2 }));
const TAG_A = id(500);
const TAG_B = id(501);

function issuesOf(result: { success: boolean; error?: { issues: readonly { path: PropertyKey[]; code: string }[] } }) {
  expect(result.success).toBe(false);
  return (result.error?.issues ?? []).map((issue) => ({ path: issue.path.map(String).join('.'), code: issue.code }));
}

describe('[contracts:batch] bulk and undo contracts', () => {
  it('[contracts:batch] the bulk accepts 1 to 100 tasks; 0 and 101 are refused in tasks', () => {
    expect(BULK_UPDATE_TASKS_MAX).toBe(100);
    expect(BulkUpdateTasksInput.safeParse({ tasks: items(1), changes: { priority: 'high' } }).success).toBe(true);
    expect(BulkUpdateTasksInput.safeParse({ tasks: items(100), changes: { priority: 'high' } }).success).toBe(true);
    expect(issuesOf(BulkUpdateTasksInput.safeParse({ tasks: [], changes: { priority: 'high' } }))).toEqual([{ path: 'tasks', code: 'too_small' }]);
    expect(issuesOf(BulkUpdateTasksInput.safeParse({ tasks: items(101), changes: { priority: 'high' } }))).toEqual([{ path: 'tasks', code: 'too_big' }]);
  });

  it('[contracts:batch] tags up to TAG_IDS_MAX in each list; above that it is too_big', () => {
    const tags = (count: number) => Array.from({ length: count }, (_, index) => id(1000 + index));
    expect(BulkChanges.safeParse({ addTagIds: tags(TAG_IDS_MAX), removeTagIds: tags(TAG_IDS_MAX) }).success).toBe(true);
    expect(issuesOf(BulkChanges.safeParse({ addTagIds: tags(TAG_IDS_MAX + 1) }))).toEqual([{ path: 'addTagIds', code: 'too_big' }]);
    expect(issuesOf(BulkChanges.safeParse({ removeTagIds: tags(TAG_IDS_MAX + 1) }))).toEqual([{ path: 'removeTagIds', code: 'too_big' }]);
  });

  it('[contracts:batch] changes is strict: title, description and an unknown field are refused', () => {
    expect(issuesOf(BulkChanges.safeParse({ title: 'New' }))).toEqual([{ path: '', code: 'unrecognized_keys' }]);
    expect(issuesOf(BulkChanges.safeParse({ descriptionMd: 'text' }))).toEqual([{ path: '', code: 'unrecognized_keys' }]);
    expect(issuesOf(BulkChanges.safeParse({ recurrence: null }))).toEqual([{ path: '', code: 'unrecognized_keys' }]);
    expect(
      BulkChanges.safeParse({
        statusId: id(9),
        priority: null,
        taskType: 'bug',
        startDate: '2026-11-18',
        dueDate: null,
        assigneeActorId: null,
        estimateMinutes: 30,
        fields: [{ fieldId: id(10), value: 'x' }],
      }).success,
    ).toBe(true);
  });

  it('[contracts:batch] without any change it is empty_changes; empty lists do not count', () => {
    expect(bulkChangesIssues(BulkChanges.parse({}))).toEqual([{ path: ['changes'], code: 'empty_changes' }]);
    expect(bulkChangesIssues(BulkChanges.parse({ addTagIds: [], removeTagIds: [], fields: [] }))).toEqual([{ path: ['changes'], code: 'empty_changes' }]);
    expect(bulkChangesIssues(BulkChanges.parse({ priority: null }))).toEqual([]);
    expect(bulkChangesIssues(BulkChanges.parse({ removeTagIds: [TAG_A] }))).toEqual([]);
    expect(bulkChangesIssues(BulkChanges.parse({ fields: [{ fieldId: id(10), value: null }] }))).toEqual([]);
  });

  it('[contracts:batch] the same tag in addTagIds and removeTagIds is tag_in_both on the index in addTagIds', () => {
    expect(bulkChangesIssues(BulkChanges.parse({ addTagIds: [TAG_B, TAG_A], removeTagIds: [TAG_A] }))).toEqual([
      { path: ['changes', 'addTagIds', 1], code: 'tag_in_both' },
    ]);
  });

  it('[contracts:batch] the response requires spawnedRef on each changed task and only accepts the known reasons', () => {
    expect(BULK_SKIP_REASONS).toEqual(['not_found', 'archived', 'conflict', 'start_after_due']);
    const changed = { id: id(1), ref: 'TASK-1', revision: 2, spawnedRef: null };
    const response = { changed: [changed], skipped: [{ id: id(2), ref: null, reason: 'not_found' }], unchanged: [id(3)] };
    expect(BulkUpdateTasksResponse.safeParse(response).success).toBe(true);
    const withoutSpawned = { id: changed.id, ref: changed.ref, revision: changed.revision };
    expect(issuesOf(BulkUpdateTasksResponse.safeParse({ ...response, changed: [withoutSpawned] }))).toEqual([{ path: 'changed.0.spawnedRef', code: 'invalid_type' }]);
    expect(issuesOf(BulkUpdateTasksResponse.safeParse({ ...response, changed: [{ ...changed, revision: 1 }] }))).toEqual([{ path: 'changed.0.revision', code: 'too_small' }]);
    expect(issuesOf(BulkUpdateTasksResponse.safeParse({ ...response, skipped: [{ id: id(2), ref: 'TASK-2', reason: 'locked' }] }))).toEqual([
      { path: 'skipped.0.reason', code: 'invalid_value' },
    ]);
  });

  it('[contracts:batch] undo accepts 1 to 100 steps and returns the effect, the reason and the kept occurrence', () => {
    expect(UndoBulkUpdateTasksInput.safeParse({ steps: steps(100) }).success).toBe(true);
    expect(issuesOf(UndoBulkUpdateTasksInput.safeParse({ steps: [] }))).toEqual([{ path: 'steps', code: 'too_small' }]);
    expect(issuesOf(UndoBulkUpdateTasksInput.safeParse({ steps: steps(101) }))).toEqual([{ path: 'steps', code: 'too_big' }]);
    const item = { id: id(1), ref: 'TASK-1', effect: 'kept', reason: 'changed_after_bulk', keptOccurrence: 'TASK-9' };
    expect(UndoBulkUpdateTasksResponse.safeParse({ items: [item] }).success).toBe(true);
    expect(issuesOf(UndoBulkUpdateTasksResponse.safeParse({ items: [{ ...item, effect: 'archived' }] }))).toEqual([{ path: 'items.0.effect', code: 'invalid_value' }]);
    const withoutOccurrence = { id: item.id, ref: item.ref, effect: item.effect, reason: item.reason };
    expect(issuesOf(UndoBulkUpdateTasksResponse.safeParse({ items: [withoutOccurrence] }))).toEqual([{ path: 'items.0.keptOccurrence', code: 'invalid_type' }]);
  });
});
