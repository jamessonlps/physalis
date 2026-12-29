import { describe, expect, it } from 'vitest';
import {
  ActivityEntry,
  FIELD_NUMBER_LIMIT,
  FIELD_TEXT_MAX,
  FIELD_VALUE_CHANGES_MAX,
  FieldValue,
  SetTaskFieldsInput,
  TaskFieldValues,
  TaskFieldsOutput,
  TaskSearchResult,
  TaskSummary,
} from './index.ts';

const ID = '019a0000-0000-7000-8000-000000001100';
const FIELD = '019a0000-0000-7000-8000-000000009001';
const FIELD_2 = '019a0000-0000-7000-8000-000000009002';
const OPTION = '019a0000-0000-7000-8000-000000009101';
const ACTOR = '019a0000-0000-7000-8000-000000001002';

const SUMMARY = {
  id: ID,
  ref: 'TASK-1',
  title: 'Review it',
  listId: ID,
  parentTaskId: null,
  statusId: ID,
  statusGroup: 'active',
  priority: null,
  taskType: 'task',
  startDate: null,
  dueDate: null,
  assigneeActorId: null,
  estimateMinutes: null,
  position: 'a0',
  revision: 1,
  updatedByActorId: null,
  updatedAt: '2026-11-07T12:00:00.000Z',
  subtasks: { total: 0, closed: 0 },
  tags: [],
  checklist: { total: 0, closed: 0 },
  fields: { [FIELD]: 'text', [FIELD_2]: 12.5 },
  blockedBy: 0,
  blocking: 0,
};

const without = (value: Record<string, unknown>, field: string) => Object.fromEntries(Object.entries(value).filter(([key]) => key !== field));
const SEARCH_RESULT = { ...without(SUMMARY, 'position'), score: 0.5, snippet: null };

describe('field value contracts', () => {
  it('[contracts:field-values] FieldValue is text or a number, and TaskFieldValues is a map by field id', () => {
    expect(FieldValue.parse('2026-11-16')).toBe('2026-11-16');
    expect(FieldValue.parse(42)).toBe(42);
    expect(FieldValue.safeParse(null).success).toBe(false);
    expect(FieldValue.safeParse(true).success).toBe(false);
    expect(TaskFieldValues.parse({})).toEqual({});
    expect(TaskFieldValues.parse({ [FIELD]: OPTION, [FIELD_2]: 7 })).toEqual({ [FIELD]: OPTION, [FIELD_2]: 7 });
    expect(TaskFieldValues.safeParse({ 'not-an-id': 'x' }).success).toBe(false);
    expect(TaskFieldValues.safeParse({ [FIELD]: null }).success).toBe(false);
    expect(TaskFieldsOutput.parse({ taskId: ID, fields: { [FIELD]: 1 } }).fields).toEqual({ [FIELD]: 1 });
    expect(TaskFieldsOutput.safeParse({ fields: {} }).success).toBe(false);
  });

  it('[contracts:field-values] fields is required in the summary and in the search', () => {
    expect(TaskSummary.parse(SUMMARY).fields).toEqual({ [FIELD]: 'text', [FIELD_2]: 12.5 });
    expect(TaskSummary.safeParse(without(SUMMARY, 'fields')).success).toBe(false);
    expect(TaskSummary.safeParse({ ...SUMMARY, fields: { [FIELD]: null } }).success).toBe(false);
    expect(TaskSearchResult.parse(SEARCH_RESULT).fields).toEqual({ [FIELD]: 'text', [FIELD_2]: 12.5 });
    expect(TaskSearchResult.safeParse(without(SEARCH_RESULT, 'fields')).success).toBe(false);
  });

  it('[contracts:field-values] the write request accepts text, a finite number and null, and refuses NaN and infinity', () => {
    const request = SetTaskFieldsInput.parse({
      changes: [
        { fieldId: FIELD, value: 'text' },
        { fieldId: FIELD_2, value: -3.5 },
        { fieldId: OPTION, value: null },
      ],
    });
    expect(request.changes.map((change) => change.value)).toEqual(['text', -3.5, null]);
    expect(SetTaskFieldsInput.safeParse({ changes: [{ fieldId: FIELD, value: Number.NaN }] }).success).toBe(false);
    expect(SetTaskFieldsInput.safeParse({ changes: [{ fieldId: FIELD, value: Number.POSITIVE_INFINITY }] }).success).toBe(false);
    expect(SetTaskFieldsInput.safeParse({ changes: [{ fieldId: FIELD, value: Number.NEGATIVE_INFINITY }] }).success).toBe(false);
    expect(SetTaskFieldsInput.safeParse({ changes: [{ fieldId: FIELD, value: true }] }).success).toBe(false);
    expect(SetTaskFieldsInput.safeParse({ changes: [{ fieldId: FIELD }] }).success).toBe(false);
    expect(SetTaskFieldsInput.safeParse({ changes: [{ fieldId: 'x', value: 'a' }] }).success).toBe(false);
    expect(SetTaskFieldsInput.safeParse({}).success).toBe(false);
  });

  it('[contracts:field-values] the request accepts up to 50 changes and the constants match the database', () => {
    expect(FIELD_VALUE_CHANGES_MAX).toBe(50);
    expect(FIELD_TEXT_MAX).toBe(1000);
    expect(FIELD_NUMBER_LIMIT).toBe(1e15);
    const change = { fieldId: FIELD, value: 'a' };
    expect(SetTaskFieldsInput.safeParse({ changes: Array.from({ length: FIELD_VALUE_CHANGES_MAX }, () => change) }).success).toBe(true);
    expect(SetTaskFieldsInput.safeParse({ changes: Array.from({ length: FIELD_VALUE_CHANGES_MAX + 1 }, () => change) }).success).toBe(false);
    expect(SetTaskFieldsInput.parse({ changes: [] }).changes).toEqual([]);
  });

  it('[contracts:field-values] the activity detail has the field variant and refuses an incomplete one', () => {
    const entry = {
      id: ID,
      operation: 'set_field_value',
      revision: null,
      createdAt: '2026-11-07T12:00:00.000Z',
      actor: { id: ACTOR, kind: 'user', name: 'Dev' },
      session: null,
      changes: [],
      detail: { kind: 'field', fieldId: FIELD, name: 'Effort', type: 'number', from: null, to: 8 },
    };
    expect(ActivityEntry.parse(entry).detail).toEqual(entry.detail);
    expect(ActivityEntry.parse({ ...entry, detail: { ...entry.detail, type: 'dropdown', from: 'Lowest', to: 'Highest' } }).detail).toMatchObject({ from: 'Lowest', to: 'Highest' });
    expect(ActivityEntry.safeParse({ ...entry, detail: { kind: 'field', fieldId: FIELD, name: 'Effort' } }).success).toBe(false);
    expect(ActivityEntry.safeParse({ ...entry, detail: { ...entry.detail, type: 'other' } }).success).toBe(false);
    expect(ActivityEntry.safeParse({ ...entry, detail: { ...entry.detail, fieldId: 'x' } }).success).toBe(false);
  });
});
