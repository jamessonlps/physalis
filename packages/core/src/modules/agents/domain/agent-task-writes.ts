import {
  AgentAddReminderInput,
  AgentLinkDocInput,
  AgentLinkTasksInput,
  AgentRemoveReminderInput,
  AgentUnlinkDocInput,
  AgentUnlinkTasksInput,
  DocId,
  LinkId,
  ReminderId,
  TaskId,
  type Recurrence,
  type ReminderTrigger,
  type TaskLinkRelation,
} from '@physalis/contracts';
import { parseOrFail } from '../../../shared/domain/index.ts';
import { parseDocLocator, type DocLocator } from '../../docs/domain/docs.ts';
import { normalizeCreateTaskLinkInput } from '../../task-content/domain/task-links.ts';
import { normalizeSetTaskRecurrenceInput } from '../../tasks/domain/recurrence.ts';
import { normalizeCreateReminderInput } from '../../reminders/domain/reminder.ts';

export const LINK_TASKS_OPERATION = 'link_tasks';
export const UNLINK_TASKS_OPERATION = 'unlink_tasks';
export const LINK_DOC_OPERATION = 'link_doc';
export const UNLINK_DOC_OPERATION = 'unlink_doc';
export const AGENT_SET_TASK_RECURRENCE_OPERATION = 'set_task_recurrence';
export const AGENT_ADD_REMINDER_OPERATION = 'add_reminder';
export const AGENT_REMOVE_REMINDER_OPERATION = 'remove_reminder';

export type NormalizedAgentLinkTasks = { readonly taskId: TaskId; readonly otherTaskId: TaskId; readonly relation: TaskLinkRelation };

export function normalizeAgentLinkTasksInput(taskId: unknown, value: unknown): NormalizedAgentLinkTasks {
  const parsed = parseOrFail(AgentLinkTasksInput, value);
  const request = normalizeCreateTaskLinkInput(taskId, { relation: parsed.kind, otherTaskId: parsed.otherTaskId });
  return { taskId: request.taskId, otherTaskId: request.otherTaskId, relation: request.relation };
}

export type NormalizedAgentUnlinkTasks = { readonly taskId: TaskId; readonly linkId: LinkId };

export function normalizeAgentUnlinkTasksInput(taskId: unknown, value: unknown): NormalizedAgentUnlinkTasks {
  const id = parseOrFail(TaskId, taskId, ['taskId']);
  return { taskId: id, linkId: parseOrFail(AgentUnlinkTasksInput, value).linkId };
}

export type NormalizedAgentLinkDoc = { readonly taskId: TaskId; readonly doc: DocLocator };

export function normalizeAgentLinkDocInput(taskId: unknown, value: unknown): NormalizedAgentLinkDoc {
  const id = parseOrFail(TaskId, taskId, ['taskId']);
  const locator = parseDocLocator(parseOrFail(AgentLinkDocInput, value).doc);
  return { taskId: id, doc: locator.by === 'id' ? { by: 'id', id: DocId.parse(locator.id.toLowerCase()) } : locator };
}

export type NormalizedAgentUnlinkDoc = { readonly taskId: TaskId; readonly linkId: LinkId };

export function normalizeAgentUnlinkDocInput(taskId: unknown, value: unknown): NormalizedAgentUnlinkDoc {
  const id = parseOrFail(TaskId, taskId, ['taskId']);
  return { taskId: id, linkId: parseOrFail(AgentUnlinkDocInput, value).linkId };
}

export type NormalizedAgentSetTaskRecurrence = { readonly taskId: TaskId; readonly recurrence: Recurrence | null };

export function normalizeAgentSetTaskRecurrenceInput(taskId: unknown, value: unknown): NormalizedAgentSetTaskRecurrence {
  return normalizeSetTaskRecurrenceInput(taskId, value);
}

export type NormalizedAgentAddReminder = { readonly taskId: TaskId; readonly trigger: ReminderTrigger };

export function normalizeAgentAddReminderInput(taskId: unknown, value: unknown): NormalizedAgentAddReminder {
  const id = parseOrFail(TaskId, taskId, ['taskId']);
  const parsed = parseOrFail(AgentAddReminderInput, value);
  return { taskId: id, trigger: normalizeCreateReminderInput(id, parsed.trigger).trigger };
}

export type NormalizedAgentRemoveReminder = { readonly taskId: TaskId; readonly reminderId: ReminderId };

export function normalizeAgentRemoveReminderInput(taskId: unknown, value: unknown): NormalizedAgentRemoveReminder {
  const id = parseOrFail(TaskId, taskId, ['taskId']);
  return { taskId: id, reminderId: parseOrFail(AgentRemoveReminderInput, value).reminderId };
}
