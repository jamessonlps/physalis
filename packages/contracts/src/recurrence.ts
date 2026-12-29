import './zod-runtime.ts';
import { z } from 'zod';
import { TaskId } from './ids.ts';

export const RecurrenceWeekday = z.int().min(0).max(6);
export type RecurrenceWeekday = z.infer<typeof RecurrenceWeekday>;

export const RECURRENCE_INTERVAL_MAX = 365;

export const RECURRENCE_KINDS = ['daily', 'weekly', 'monthly', 'every_n_days'] as const;

export const RecurrenceRule = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('daily') }),
  z.strictObject({ kind: z.literal('weekly'), weekdays: z.array(RecurrenceWeekday).min(1).max(7) }),
  z.strictObject({ kind: z.literal('monthly') }),
  z.strictObject({ kind: z.literal('every_n_days'), interval: z.int().min(1).max(RECURRENCE_INTERVAL_MAX) }),
]);
export type RecurrenceRule = z.infer<typeof RecurrenceRule>;

export const RECURRENCE_FROM = ['due', 'closed'] as const;
export const RecurrenceFrom = z.enum(RECURRENCE_FROM);
export type RecurrenceFrom = z.infer<typeof RecurrenceFrom>;

export const Recurrence = z.strictObject({ rule: RecurrenceRule, from: RecurrenceFrom });
export type Recurrence = z.infer<typeof Recurrence>;

export const StoredRecurrence = z.strictObject({
  rule: RecurrenceRule,
  from: RecurrenceFrom,
  anchorDay: z.int().min(1).max(31).nullable(),
});
export type StoredRecurrence = z.infer<typeof StoredRecurrence>;

export const TaskRecurrenceOutput = z.object({ taskId: TaskId, recurrence: Recurrence.nullable() });
export type TaskRecurrenceOutput = z.infer<typeof TaskRecurrenceOutput>;

export const SetTaskRecurrenceInput = z.object({ recurrence: Recurrence.nullable() });
export type SetTaskRecurrenceInput = z.input<typeof SetTaskRecurrenceInput>;
export type ParsedSetTaskRecurrenceInput = z.output<typeof SetTaskRecurrenceInput>;

export const SetTaskRecurrenceResponse = TaskRecurrenceOutput;
export type SetTaskRecurrenceResponse = TaskRecurrenceOutput;
