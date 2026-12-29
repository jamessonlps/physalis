import './zod-runtime.ts';
import { z } from 'zod';
import { FieldId, TaskId } from './ids.ts';

export const FIELD_TEXT_MAX = 1000;
export const FIELD_NUMBER_LIMIT = 1e15;
export const FIELD_VALUE_CHANGES_MAX = 50;

export const SET_TASK_FIELDS_OPERATION = 'set_task_fields';
export const SET_FIELD_VALUE_OPERATION = 'set_field_value';

export const FieldValue = z.union([z.string(), z.number()]);
export type FieldValue = z.infer<typeof FieldValue>;

export const TaskFieldValues = z.record(FieldId, FieldValue);
export type TaskFieldValues = z.infer<typeof TaskFieldValues>;

export const TaskFieldsOutput = z.object({ taskId: TaskId, fields: TaskFieldValues });
export type TaskFieldsOutput = z.infer<typeof TaskFieldsOutput>;

export const FieldValueInput = z.union([z.string(), z.number(), z.null()]);
export type FieldValueInput = z.infer<typeof FieldValueInput>;

export const FieldValueChange = z.object({ fieldId: FieldId, value: FieldValueInput });
export type FieldValueChange = z.infer<typeof FieldValueChange>;

export const SetTaskFieldsInput = z.object({ changes: z.array(FieldValueChange).max(FIELD_VALUE_CHANGES_MAX) });
export type SetTaskFieldsInput = z.input<typeof SetTaskFieldsInput>;
export type ParsedSetTaskFieldsInput = z.output<typeof SetTaskFieldsInput>;

export const SetTaskFieldsResponse = TaskFieldsOutput;
export type SetTaskFieldsResponse = TaskFieldsOutput;
