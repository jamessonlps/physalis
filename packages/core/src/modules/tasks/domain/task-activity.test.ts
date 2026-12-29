import { TASK_CHANGE_FIELDS, TaskId } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { ActivityCursorKey } from './cursor.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { parseToday } from './my-work.ts';
import { activityChanges, activityDetail, normalizeSubtasksInput, normalizeTaskActivityInput, taskActivityPage } from './task-activity.ts';

const TASK_ID = '019a0000-0000-7000-8000-000000001201';
const OTHER_TASK_ID = '019a0000-0000-7000-8000-000000001202';
const ACTIVITY_ID = '019a0000-0000-7000-8000-000000001301';
const ACTOR_ID = '019a0000-0000-7000-8000-000000001002';

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse the request');
}

describe('[core:activity-changes] changes derived from before and after', () => {
  it('[core:activity-changes] a creation has no changes, even with the whole task in after', () => {
    const created = { id: TASK_ID, title: 'New', priority: 'high', revision: 1 };
    expect(activityChanges('create_task', null, created)).toEqual([]);
  });

  it('[core:activity-changes] update_task becomes one change per changed field, with the value from before and the one from after', () => {
    const changes = activityChanges(
      'update_task',
      { title: 'Old', priority: null, estimateMinutes: 30, dueDate: '2026-11-10' },
      { title: 'New', priority: 'urgent', estimateMinutes: 45, dueDate: null },
    );

    expect(changes).toEqual([
      { field: 'title', from: 'Old', to: 'New' },
      { field: 'priority', from: null, to: 'urgent' },
      { field: 'dueDate', from: '2026-11-10', to: null },
      { field: 'estimateMinutes', from: 30, to: 45 },
    ]);
  });

  it('[core:activity-changes] comes out in the order of the update_task fields, not in the order the JSON was written', () => {
    const after = Object.fromEntries([...TASK_CHANGE_FIELDS].reverse().map((field) => [field, field === 'estimateMinutes' ? 5 : 'x']));
    expect(activityChanges('update_task', {}, after).map((change) => change.field)).toEqual([...TASK_CHANGE_FIELDS]);
  });

  it('[core:activity-changes] a field that did not exist in before counts as empty (null)', () => {
    expect(activityChanges('update_task', {}, { assigneeActorId: ACTOR_ID })).toEqual([
      { field: 'assigneeActorId', from: null, to: ACTOR_ID },
    ]);
  });

  it('[core:activity-changes] only what is in after counts: a field only in before and a field outside the list are ignored', () => {
    expect(activityChanges('update_task', { title: 'A', secretValue: 'x' }, { statusId: 'status-2', another: 1 })).toEqual([
      { field: 'statusId', from: null, to: 'status-2' },
    ]);
  });

  it('[core:activity-changes] the undo compensation shows the restored fields; archiving has no field change', () => {
    expect(activityChanges('undo_session', { title: 'From the session', dueDate: null }, { title: 'Original', dueDate: '2026-11-10' })).toEqual([
      { field: 'title', from: 'From the session', to: 'Original' },
      { field: 'dueDate', from: null, to: '2026-11-10' },
    ]);
    expect(activityChanges('undo_session', { archivedAt: null }, { archivedAt: '2026-11-09T12:00:00.000Z' })).toEqual([]);
  });

  it('[core:activity-changes] an unknown operation (for example a future one) has no changes and does not read the content', () => {
    expect(activityChanges('move_task', 'anything', 42)).toEqual([]);
  });

  it('[core:activity-changes] add_tag and remove_tag do not change fields: the tag comes in detail, from after (add) or from before (remove)', () => {
    const tag = { tagId: '019a0000-0000-7000-8000-000000004001', name: 'backend' };
    expect(activityChanges('add_tag', null, tag)).toEqual([]);
    expect(activityChanges('remove_tag', tag, null)).toEqual([]);
    expect(activityDetail('add_tag', null, tag)).toEqual({ kind: 'tag', ...tag });
    expect(activityDetail('remove_tag', tag, null)).toEqual({ kind: 'tag', ...tag });
    expect(activityDetail('update_task', { title: 'a' }, { title: 'b' })).toBeNull();
    expect(activityDetail('create_task', null, { id: TASK_ID })).toBeNull();
    expect(() => activityDetail('add_tag', null, { tagId: 'x' })).toThrow();
  });

  it('[contracts:attachments] add_attachment reads the after and remove_attachment reads the before, without changing fields; data outside the format throws', () => {
    const attachment = { attachmentId: '019a0000-0000-7000-8000-000000007002', fileId: '019a0000-0000-7000-8000-000000007001', name: 'report.pdf' };
    const detail = { kind: 'attachment', attachmentId: attachment.attachmentId, name: 'report.pdf' };
    expect(activityChanges('add_attachment', null, attachment)).toEqual([]);
    expect(activityChanges('remove_attachment', attachment, null)).toEqual([]);
    expect(activityDetail('add_attachment', null, attachment)).toEqual(detail);
    expect(activityDetail('remove_attachment', attachment, null)).toEqual(detail);
    expect(() => activityDetail('add_attachment', attachment, null)).toThrow();
    expect(() => activityDetail('remove_attachment', null, attachment)).toThrow();
  });

  it('[core:github-pull-request-activity] link_pull_request reads the after and unlink_pull_request reads the before, without changing fields; data outside the format throws', () => {
    const pullRequest = { pullRequestId: '019a0000-0000-7000-8000-000000007003', owner: 'physalis', repo: 'app', number: 42 };
    const detail = { kind: 'pull_request', ...pullRequest };
    expect(activityChanges('link_pull_request', null, pullRequest)).toEqual([]);
    expect(activityDetail('link_pull_request', null, pullRequest)).toEqual(detail);
    expect(activityDetail('unlink_pull_request', pullRequest, null)).toEqual(detail);
    expect(() => activityDetail('link_pull_request', pullRequest, null)).toThrow();
    expect(() => activityDetail('unlink_pull_request', null, { ...pullRequest, number: 0 })).toThrow();
  });

  it('[core:checklist-detail] checklist operations do not change fields: the detail carries the checklist, the item and what changed', () => {
    const base = { checklistId: '019a0000-0000-7000-8000-000000007001', title: 'Review' };
    const detail = (rest: Record<string, unknown>) => ({ kind: 'checklist', ...base, text: null, previousTitle: null, previousText: null, done: null, ...rest });
    expect(activityChanges('add_checklist_item', null, { ...base, text: 'a' })).toEqual([]);
    expect(activityDetail('create_checklist', null, base)).toEqual(detail({}));
    expect(activityDetail('add_checklist_item', null, { ...base, text: 'a' })).toEqual(detail({ text: 'a' }));
    expect(activityDetail('rename_checklist', { ...base, title: 'Before' }, base)).toEqual(detail({ previousTitle: 'Before' }));
    expect(activityDetail('delete_checklist', { ...base, items: 2 }, null)).toEqual(detail({}));
    expect(activityDetail('delete_checklist_item', { ...base, text: 'a' }, null)).toEqual(detail({ text: 'a' }));
    expect(activityDetail('reorder_checklist_items', { ...base, itemIds: [] }, { ...base, itemIds: [] })).toEqual(detail({}));
    expect(activityDetail('update_checklist_item', { ...base, text: 'a', done: false }, { ...base, text: 'a', done: true })).toEqual(detail({ text: 'a', done: true }));
    expect(activityDetail('update_checklist_item', { ...base, text: 'a', done: true }, { ...base, text: 'b', done: true })).toEqual(detail({ text: 'b', previousText: 'a' }));
    expect(activityDetail('update_checklist_item', { ...base, text: 'a', done: false }, { ...base, text: 'b', done: true })).toEqual(
      detail({ text: 'b', previousText: 'a', done: true }),
    );
    expect(activityDetail('update_checklist_item', { ...base, text: 'a', done: true }, { ...base, text: 'a', done: true })).toEqual(detail({ text: 'a' }));
    expect(() => activityDetail('update_checklist_item', { ...base }, { ...base })).toThrow();
    expect(() => activityDetail('create_checklist', null, { title: 'no id' })).toThrow();
  });

  it('[core:activity-changes] set_field_value does not change task fields: the detail carries the field, the type and the value from before and after (null is empty)', () => {
    const field = { fieldId: '019a0000-0000-7000-8000-000000009001', name: 'Effort', type: 'dropdown' };
    expect(activityChanges('set_field_value', { ...field, value: null }, { ...field, value: 'Highest' })).toEqual([]);
    expect(activityDetail('set_field_value', { ...field, value: null }, { ...field, value: 'Highest' })).toEqual({ kind: 'field', ...field, from: null, to: 'Highest' });
    expect(activityDetail('set_field_value', { ...field, type: 'number', value: 3 }, { ...field, type: 'number', value: null })).toEqual({
      kind: 'field',
      ...field,
      type: 'number',
      from: 3,
      to: null,
    });
    expect(() => activityDetail('set_field_value', null, { ...field, value: 'x' })).toThrow();
    expect(() => activityDetail('set_field_value', { ...field, value: 'x' }, { ...field, type: 'other', value: 'x' })).toThrow();
  });

  it('[core:activity-changes] update_task data outside the format throws an error, so persistence turns it into a PersistenceError', () => {
    expect(() => activityChanges('update_task', null, { title: 'x' })).toThrow();
    expect(() => activityChanges('update_task', {}, { title: { inside: 'object' } })).toThrow();
    expect(() => activityChanges('update_task', { priority: true }, { priority: 'high' })).toThrow();
  });
});

describe('reads that receive the task id', () => {
  it('the subtasks read accepts a UUID or a ref and refuses the rest with invalid_locator on task', () => {
    expect(normalizeSubtasksInput(TASK_ID)).toBe(TASK_ID);
    expect(normalizeSubtasksInput('task-1')).toBe('TASK-1');
    expect(failureOf(() => normalizeSubtasksInput('x'))).toEqual({
      kind: 'validation',
      issues: [{ path: ['task'], code: 'invalid_locator' }],
    });
    expect(failureOf(() => normalizeSubtasksInput(undefined))).toEqual({
      kind: 'validation',
      issues: [{ path: ['task'], code: 'invalid_locator' }],
    });
  });

  it('the history starts on the first page with 50 items and accepts a limit from 1 to 100', () => {
    expect(normalizeTaskActivityInput(TASK_ID, {})).toEqual({ taskId: TASK_ID, limit: 50, cursor: null });
    expect(normalizeTaskActivityInput(TASK_ID, { limit: 100 }).limit).toBe(100);
    expect(failureOf(() => normalizeTaskActivityInput(TASK_ID, { limit: 101 }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['limit'], code: 'too_big' }],
    });
    expect(failureOf(() => normalizeTaskActivityInput('x', {}))).toMatchObject({ kind: 'validation' });
  });

  it('[core:cursor] the history cursor is valid for the same task and not for another', () => {
    const origin = taskActivityPage(TaskId.parse(TASK_ID), null);
    const key = ActivityCursorKey.parse({ c: '2026-11-07T12:00:00.000123Z', id: ACTIVITY_ID });
    const cursor = encodeCursor(origin.queryHash, key);

    expect(taskActivityPage(TaskId.parse(TASK_ID), normalizeTaskActivityInput(TASK_ID, { cursor, limit: 3 }).cursor).after).toEqual(key);
    expect(taskActivityPage(TaskId.parse(TASK_ID), normalizeTaskActivityInput(TASK_ID, { cursor: null }).cursor).after).toBeNull();
    expect(failureOf(() => taskActivityPage(TaskId.parse(OTHER_TASK_ID), cursor))).toEqual({
      kind: 'validation',
      issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }],
    });
  });
});

describe('"My work": the "today" of the caller', () => {
  it('accepts a date in YYYY-MM-DD and refuses text, an impossible date and year zero in today', () => {
    expect(parseToday('2026-11-07')).toBe('2026-11-07');
    for (const wrong of ['today', '07/11/2026', '2026-02-30', '0000-01-01', undefined]) {
      expect(failureOf(() => parseToday(wrong))).toMatchObject({ kind: 'validation', issues: [{ path: ['today'] }] });
    }
  });
});
