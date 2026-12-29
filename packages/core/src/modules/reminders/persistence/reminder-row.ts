import { Reminder, ReminderTrigger, StatusGroup } from '@physalis/contracts';
import { reminders } from '@physalis/db';
import { z } from 'zod';

export const REMINDER_COLUMNS = {
  id: reminders.id,
  taskId: reminders.itemId,
  triggerKind: reminders.triggerKind,
  daysBefore: reminders.daysBefore,
  timeOfDay: reminders.timeOfDay,
  at: reminders.at,
  fireAt: reminders.fireAt,
  state: reminders.state,
  sentAt: reminders.sentAt,
  errorCode: reminders.errorCode,
};

const TriggerRow = z.object({
  triggerKind: z.enum(['before_due', 'at']),
  daysBefore: z.int().nullable(),
  timeOfDay: z.string().nullable(),
  at: z.date().nullable(),
});

const ReminderRow = TriggerRow.extend({
  id: z.uuid(),
  taskId: z.uuid(),
  fireAt: z.date().nullable(),
  state: z.string(),
  sentAt: z.date().nullable(),
  errorCode: z.string().nullable(),
});

export function isoOrNull(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

export function triggerOf(row: unknown): ReminderTrigger {
  const parsed = TriggerRow.parse(row);
  return ReminderTrigger.parse(
    parsed.triggerKind === 'at'
      ? { kind: 'at', at: isoOrNull(parsed.at) }
      : { kind: 'before_due', daysBefore: parsed.daysBefore, time: String(parsed.timeOfDay).slice(0, 5) },
  );
}

export function triggerColumns(trigger: ReminderTrigger): { triggerKind: ReminderTrigger['kind']; daysBefore: number | null; timeOfDay: string | null; at: Date | null } {
  return trigger.kind === 'at'
    ? { triggerKind: 'at', daysBefore: null, timeOfDay: null, at: new Date(trigger.at) }
    : { triggerKind: 'before_due', daysBefore: trigger.daysBefore, timeOfDay: trigger.time, at: null };
}

export function toReminder(row: unknown): Reminder {
  const parsed = ReminderRow.parse(row);
  return Reminder.parse({
    id: parsed.id,
    taskId: parsed.taskId,
    trigger: triggerOf(parsed),
    fireAt: isoOrNull(parsed.fireAt),
    state: parsed.state,
    sentAt: isoOrNull(parsed.sentAt),
    errorCode: parsed.errorCode,
  });
}

export const TaskStateRow = z.object({
  dueDate: z.string().nullable(),
  statusGroup: StatusGroup,
  archived: z.boolean(),
  deleted: z.boolean(),
});
