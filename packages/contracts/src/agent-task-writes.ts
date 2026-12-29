import './zod-runtime.ts';
import { z } from 'zod';
import { IsoDateTime } from './tasks.ts';
import { DocIdOrRef, LinkId, ReminderId, TaskId, TaskRef } from './ids.ts';
import { ReferencedDoc } from './item-references.ts';
import { TaskLink, TaskLinkRelation } from './links.ts';
import { Recurrence } from './recurrence.ts';
import { ReminderState, ReminderTrigger } from './reminders.ts';

export const AGENT_TASK_REMINDERS_MAX = 20;

export const AgentReminder = z.object({
  id: ReminderId,
  trigger: ReminderTrigger,
  fireAt: IsoDateTime.nullable(),
  state: ReminderState,
});
export type AgentReminder = z.infer<typeof AgentReminder>;

export const AgentLinkTasksInput = z.object({
  otherTaskId: TaskId,
  kind: TaskLinkRelation.describe('blocks (this task blocks the other), blocked_by (this task waits for the other) or related.'),
});
export type AgentLinkTasksInput = z.input<typeof AgentLinkTasksInput>;

export const AgentLinkTasksResponse = z.object({ id: TaskId, ref: TaskRef, link: TaskLink });
export type AgentLinkTasksResponse = z.infer<typeof AgentLinkTasksResponse>;

export const AgentUnlinkTasksInput = z.object({ linkId: LinkId.describe('The link id, as get_item (links) or link_tasks returned it.') });
export type AgentUnlinkTasksInput = z.input<typeof AgentUnlinkTasksInput>;

export const AgentUnlinkTasksResponse = z.object({ id: TaskId, ref: TaskRef, linkId: LinkId });
export type AgentUnlinkTasksResponse = z.infer<typeof AgentUnlinkTasksResponse>;

export const AgentLinkDocInput = z.object({ doc: DocIdOrRef.describe('The doc: its id (UUID) or its ref (DOC-7).') });
export type AgentLinkDocInput = z.input<typeof AgentLinkDocInput>;

export const AgentLinkDocResponse = z.object({ id: TaskId, ref: TaskRef, link: z.object({ id: LinkId, doc: ReferencedDoc }) });
export type AgentLinkDocResponse = z.infer<typeof AgentLinkDocResponse>;

export const AgentUnlinkDocInput = z.object({ linkId: LinkId.describe('The link id, as get_item (docs, linkId) or link_doc returned it.') });
export type AgentUnlinkDocInput = z.input<typeof AgentUnlinkDocInput>;

export const AgentUnlinkDocResponse = z.object({ id: TaskId, ref: TaskRef, linkId: LinkId });
export type AgentUnlinkDocResponse = z.infer<typeof AgentUnlinkDocResponse>;

export const AgentSetTaskRecurrenceInput = z.object({
  recurrence: Recurrence.nullable().describe('The rule ({ rule, from }), or null to stop repeating.'),
});
export type AgentSetTaskRecurrenceInput = z.input<typeof AgentSetTaskRecurrenceInput>;

export const AgentSetTaskRecurrenceResponse = z.object({ id: TaskId, ref: TaskRef, recurrence: Recurrence.nullable() });
export type AgentSetTaskRecurrenceResponse = z.infer<typeof AgentSetTaskRecurrenceResponse>;

export const AgentAddReminderInput = z.object({
  trigger: ReminderTrigger.describe(
    'before_due { daysBefore 0 to 365, time HH:MM } (needs a due date) or at { at: ISO 8601 instant with a time zone }; the instant must be in the future.',
  ),
});
export type AgentAddReminderInput = z.input<typeof AgentAddReminderInput>;

export const AgentAddReminderResponse = z.object({ id: TaskId, ref: TaskRef, reminder: AgentReminder });
export type AgentAddReminderResponse = z.infer<typeof AgentAddReminderResponse>;

export const AgentRemoveReminderInput = z.object({ reminderId: ReminderId.describe('The reminder id, as get_item (reminders) or add_reminder returned it.') });
export type AgentRemoveReminderInput = z.input<typeof AgentRemoveReminderInput>;

export const AgentRemoveReminderResponse = z.object({ id: TaskId, ref: TaskRef, reminderId: ReminderId });
export type AgentRemoveReminderResponse = z.infer<typeof AgentRemoveReminderResponse>;
