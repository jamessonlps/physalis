import { describe, expect, it } from 'vitest';
import {
  ActivityDetail,
  RECURRENCE_FROM,
  RECURRENCE_KINDS,
  Recurrence,
  ReorderTaskResponse,
  SetTaskRecurrenceInput,
  SetTaskRecurrenceResponse,
  StoredRecurrence,
  TaskRecurrenceOutput,
  UNDO_REASONS,
  UndoItem,
  UpdateTaskResponse,
  UpdateTaskToolOutput,
} from './index.ts';

const ID = '018f4e9a-7c1b-7cc3-8d2e-6f1a2b3c4d5e';

const pathsOf = (value: unknown) => {
  const result = Recurrence.safeParse(value);
  return result.success ? [] : result.error.issues.map((issue) => issue.path);
};

describe('[contracts:recurrence] rule, base, spawnedRef, history and undo', () => {
  it('accepts each rule kind with both bases', () => {
    expect(RECURRENCE_KINDS).toEqual(['daily', 'weekly', 'monthly', 'every_n_days']);
    expect(RECURRENCE_FROM).toEqual(['due', 'closed']);
    const rules = [
      { kind: 'daily' },
      { kind: 'weekly', weekdays: [1, 3, 5] },
      { kind: 'weekly', weekdays: [0, 1, 2, 3, 4, 5, 6] },
      { kind: 'monthly' },
      { kind: 'every_n_days', interval: 1 },
      { kind: 'every_n_days', interval: 365 },
    ];
    for (const rule of rules) {
      for (const from of RECURRENCE_FROM) expect(Recurrence.parse({ rule, from })).toEqual({ rule, from });
    }
  });

  it('refuses weekly without a day, day 7, interval 0 and 366, unknown kind and base, and an extra field', () => {
    expect(pathsOf({ rule: { kind: 'weekly', weekdays: [] }, from: 'due' })).toEqual([['rule', 'weekdays']]);
    expect(pathsOf({ rule: { kind: 'weekly', weekdays: [7] }, from: 'due' })).toEqual([['rule', 'weekdays', 0]]);
    expect(pathsOf({ rule: { kind: 'weekly', weekdays: [-1] }, from: 'due' })).toEqual([['rule', 'weekdays', 0]]);
    expect(pathsOf({ rule: { kind: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 0, 1] }, from: 'due' })).toEqual([['rule', 'weekdays']]);
    expect(pathsOf({ rule: { kind: 'every_n_days', interval: 0 }, from: 'due' })).toEqual([['rule', 'interval']]);
    expect(pathsOf({ rule: { kind: 'every_n_days', interval: 366 }, from: 'due' })).toEqual([['rule', 'interval']]);
    expect(pathsOf({ rule: { kind: 'every_n_days', interval: 1.5 }, from: 'due' })).toEqual([['rule', 'interval']]);
    expect(pathsOf({ rule: { kind: 'yearly' }, from: 'due' })).toEqual([['rule', 'kind']]);
    expect(pathsOf({ rule: { kind: 'daily' }, from: 'start' })).toEqual([['from']]);
    expect(pathsOf({ rule: { kind: 'daily' } })).toEqual([['from']]);
    expect(pathsOf({ rule: { kind: 'daily', weekdays: [1] }, from: 'due' })).toEqual([['rule']]);
    expect(pathsOf({ rule: { kind: 'daily' }, from: 'due', anchorDay: 3 })).toEqual([[]]);
  });

  it('the column stores the anchor (1 to 31 or null); the read and the write accept null', () => {
    const rule = { kind: 'monthly' } as const;
    expect(StoredRecurrence.parse({ rule, from: 'due', anchorDay: 31 })).toEqual({ rule, from: 'due', anchorDay: 31 });
    expect(StoredRecurrence.parse({ rule, from: 'closed', anchorDay: null })).toEqual({ rule, from: 'closed', anchorDay: null });
    for (const anchorDay of [0, 32, undefined]) expect(StoredRecurrence.safeParse({ rule, from: 'due', anchorDay }).success).toBe(false);
    expect(SetTaskRecurrenceInput.parse({ recurrence: null })).toEqual({ recurrence: null });
    expect(SetTaskRecurrenceInput.safeParse({}).success).toBe(false);
    expect(TaskRecurrenceOutput.parse({ taskId: ID, recurrence: { rule, from: 'due' } })).toEqual({ taskId: ID, recurrence: { rule, from: 'due' } });
    expect(TaskRecurrenceOutput.safeParse({ taskId: ID, recurrence: { rule, from: 'due', anchorDay: 3 } }).success).toBe(false);
    expect(SetTaskRecurrenceResponse).toBe(TaskRecurrenceOutput);
  });

  it('spawnedRef is required in the update, reorder and update_task tool responses', () => {
    const update = { id: ID, ref: 'TASK-7', revision: 3 };
    expect(UpdateTaskResponse.safeParse(update).success).toBe(false);
    expect(UpdateTaskResponse.parse({ ...update, spawnedRef: 'TASK-8' }).spawnedRef).toBe('TASK-8');
    expect(UpdateTaskResponse.safeParse({ ...update, spawnedRef: 'DOC-8' }).success).toBe(false);
    const reorder = { id: ID, ref: 'TASK-7', statusId: ID, revision: 3 };
    expect(ReorderTaskResponse.safeParse(reorder).success).toBe(false);
    expect(ReorderTaskResponse.parse({ ...reorder, spawnedRef: null }).spawnedRef).toBeNull();
    const tool = { ...update, replayed: false, trace_id: '0af7651916cd43dd8448eb211c80319c' };
    expect(UpdateTaskToolOutput.safeParse(tool).success).toBe(false);
    expect(UpdateTaskToolOutput.parse({ ...tool, spawnedRef: 'TASK-8' }).spawnedRef).toBe('TASK-8');
  });

  it('the history gains the stored rule and the created occurrence', () => {
    const recurrence = { rule: { kind: 'weekly', weekdays: [1] }, from: 'closed' } as const;
    expect(ActivityDetail.parse({ kind: 'recurrence', recurrence })).toEqual({ kind: 'recurrence', recurrence });
    expect(ActivityDetail.parse({ kind: 'recurrence', recurrence: null })).toEqual({ kind: 'recurrence', recurrence: null });
    expect(ActivityDetail.parse({ kind: 'occurrence', ref: 'TASK-9', dueDate: '2026-11-20' })).toEqual({
      kind: 'occurrence',
      ref: 'TASK-9',
      dueDate: '2026-11-20',
    });
    expect(ActivityDetail.safeParse({ kind: 'occurrence', ref: 'TASK-9', dueDate: null }).success).toBe(false);
    expect(ActivityDetail.safeParse({ kind: 'recurrence', recurrence: { rule: { kind: 'daily' }, from: 'x' } }).success).toBe(false);
  });

  it('the undo gains the reason for the preserved occurrence', () => {
    expect(UNDO_REASONS).toContain('occurrence_by_recurrence');
    const item = { itemId: ID, ref: 'TASK-9', title: 'Review it', effect: 'preserve', reason: 'occurrence_by_recurrence', detail: null };
    expect(UndoItem.parse(item)).toEqual(item);
  });
});
