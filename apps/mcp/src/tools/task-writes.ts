import {
  AddReminderToolInput,
  AddReminderToolOutput,
  LinkDocToolInput,
  LinkDocToolOutput,
  LinkTasksToolInput,
  LinkTasksToolOutput,
  RemoveReminderToolInput,
  RemoveReminderToolOutput,
  SetTaskRecurrenceToolInput,
  SetTaskRecurrenceToolOutput,
  UnlinkDocToolInput,
  UnlinkDocToolOutput,
  UnlinkTasksToolInput,
  UnlinkTasksToolOutput,
} from '@physalis/contracts';
import { defineTool } from './define.ts';
import { resolveTasks, taskAt } from './task-access.ts';

const TASK_WRITE_RULES =
  'Write: requires the tasks:write permission of your connection. ' +
  'It does not raise the task revision and takes no expectedRevision. A task must be inside one of the places of your connection: outside them it is not_found, as if it did not exist; ' +
  'in a "Local only" space it is forbidden; an archived one is validation with the code task_archived. ' +
  'Takes an idempotency key: repeating the same request with the same key returns the stored response, with no new effect.';

export const linkTasksTool = defineTool({
  name: 'link_tasks',
  title: 'Link two tasks',
  description:
    'Links the task (ref) to another task (otherRef), each by its id (UUID) or its ref (TASK-12), with kind blocks (this task blocks the other), blocked_by (this task waits for the other) or related. ' +
    'The other task may be in another list (linking is not moving), but it must be inside one of the places of your connection, and outside a "Local only" space: outside the places it is not_found, as if it did not exist. ' +
    'Refusals (validation on otherTaskId): self_link (the same task), links_limit (one of the two already has 200 manual links), already_linked (the same link exists), opposite_link (the pair already blocks in the opposite direction) and would_cycle (blocks would close a cycle of blocks). ' +
    `The response carries the link with its id (used by unlink_tasks). ${TASK_WRITE_RULES}`,
  readOnly: false,
  input: LinkTasksToolInput,
  output: LinkTasksToolOutput,
  async run(tool, { idempotencyKey, ref, otherRef, kind }) {
    const tasks = await resolveTasks(tool, [ref, otherRef]);
    const task = taskAt(tasks, 0);
    const other = taskAt(tasks, 1);
    const { response, replayed } = await tool.core.agentLinkTasks(tool.ctx, task.id, { otherTaskId: other.id, kind }, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { ...response, replayed, trace_id: traceId };
  },
});

export const unlinkTasksTool = defineTool({
  name: 'unlink_tasks',
  title: 'Remove a link between tasks',
  description:
    'Removes a manual link (blocks, blocked_by or related) that has the task (ref: its id (UUID) or its ref, TASK-12) at one of its ends; the linkId comes from get_item (links) or from link_tasks. ' +
    'A link whose other end is outside the places of your connection, or a mention extracted from the text (those are in get_context and are not removed), is not_found. ' +
    TASK_WRITE_RULES,
  readOnly: false,
  input: UnlinkTasksToolInput,
  output: UnlinkTasksToolOutput,
  async run(tool, { idempotencyKey, ref, linkId }) {
    const task = taskAt(await resolveTasks(tool, [ref]), 0);
    const { response, replayed } = await tool.core.agentUnlinkTasks(tool.ctx, task.id, { linkId }, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { ...response, replayed, trace_id: traceId };
  },
});

export const linkDocTool = defineTool({
  name: 'link_doc',
  title: 'Link a doc to a task',
  description:
    'Links a doc (doc: its id (UUID) or its ref, DOC-7) to a task (ref: its id (UUID) or its ref, TASK-12): the explicit link the person makes in the "Docs" section of the task, which shows on both sides (the docs of get_item on the task, the references of get_item on the doc, list_references on either). ' +
    'It is not a mention: a mention is the ref written in a text, and the link does not depend on the text. ' +
    'The doc must be active (an archived or deleted doc is not_found `doc`) and, like the task, inside one of the places of your connection, and outside a "Local only" space: a doc outside the places, or in a "Local only" space, is not_found `doc`, as if it did not exist. ' +
    'Refusals (validation on docId): already_linked (the task and the doc already have a manual link) and links_limit (the task already has 100 linked docs, or the doc already has 1000 linked tasks). ' +
    `The response carries the link with its id (used by unlink_doc) and the doc. ${TASK_WRITE_RULES}`,
  readOnly: false,
  input: LinkDocToolInput,
  output: LinkDocToolOutput,
  async run(tool, { idempotencyKey, ref, doc }) {
    const task = taskAt(await resolveTasks(tool, [ref]), 0);
    const { response, replayed } = await tool.core.agentLinkDoc(tool.ctx, task.id, { doc }, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { ...response, replayed, trace_id: traceId };
  },
});

export const unlinkDocTool = defineTool({
  name: 'unlink_doc',
  title: 'Remove the link between a task and a doc',
  description:
    'Removes the explicit link between a task (ref: its id (UUID) or its ref, TASK-12) and a doc; the linkId comes from get_item (docs, linkId) or from link_doc. ' +
    'A link between two tasks (use unlink_tasks), a mention extracted from the text (it leaves when the text stops citing the ref) and a link whose doc is outside the places of your connection, in a "Local only" space or archived is not_found `link`. ' +
    TASK_WRITE_RULES,
  readOnly: false,
  input: UnlinkDocToolInput,
  output: UnlinkDocToolOutput,
  async run(tool, { idempotencyKey, ref, linkId }) {
    const task = taskAt(await resolveTasks(tool, [ref]), 0);
    const { response, replayed } = await tool.core.agentUnlinkDoc(tool.ctx, task.id, { linkId }, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { ...response, replayed, trace_id: traceId };
  },
});

export const setTaskRecurrenceTool = defineTool({
  name: 'set_task_recurrence',
  title: 'Set or stop the recurrence of a task',
  description:
    'Sets the recurrence rule of a task (ref: its id (UUID) or its ref, TASK-12), as on the screen, or stops it (recurrence null). The rule is { rule, from }: rule is { kind: daily }, { kind: weekly, weekdays: 0 (Sunday) to 6 (Saturday) }, ' +
    '{ kind: monthly } (on the day of the due date) or { kind: every_n_days, interval: 1 to 365 }; from is due (the next due date counts from the current one) or closed (from the closing day). ' +
    'The next occurrence is born only when the task is closed, never here. ' +
    'Setting the same rule again changes nothing in the history. ' +
    `The response carries the rule as it was left. ${TASK_WRITE_RULES}`,
  readOnly: false,
  input: SetTaskRecurrenceToolInput,
  output: SetTaskRecurrenceToolOutput,
  async run(tool, { idempotencyKey, ref, recurrence }) {
    const task = taskAt(await resolveTasks(tool, [ref]), 0);
    const { response, replayed } = await tool.core.agentSetTaskRecurrence(tool.ctx, task.id, { recurrence }, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { ...response, replayed, trace_id: traceId };
  },
});

export const addReminderTool = defineTool({
  name: 'add_reminder',
  title: 'Add a reminder to a task',
  description:
    'Schedules a reminder on a task (ref: its id (UUID) or its ref, TASK-12) for the person who created your connection: they get the notification, and the time follows the time zone of their profile. ' +
    'The trigger is before_due { daysBefore 0 to 365, time HH:MM } (needs a due date: otherwise validation due_date_required) or at { at: ISO 8601 instant with a time zone }; ' +
    'an instant that has already passed is validation in_the_past. With the task closed the reminder stays scheduled, with no time, and comes back if the task reopens. ' +
    `The response carries the reminder with its id (used by remove_reminder) and fireAt. ${TASK_WRITE_RULES}`,
  readOnly: false,
  input: AddReminderToolInput,
  output: AddReminderToolOutput,
  async run(tool, { idempotencyKey, ref, trigger }) {
    const task = taskAt(await resolveTasks(tool, [ref]), 0);
    const { response, replayed } = await tool.core.agentAddReminder(tool.ctx, task.id, { trigger }, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { ...response, replayed, trace_id: traceId };
  },
});

export const removeReminderTool = defineTool({
  name: 'remove_reminder',
  title: 'Remove a reminder from a task',
  description:
    'Removes a reminder of the task (ref: its id (UUID) or its ref, TASK-12), in any state; the reminderId comes from get_item (reminders) or from add_reminder. A reminder of another task, or one already removed, is not_found. ' +
    TASK_WRITE_RULES,
  readOnly: false,
  input: RemoveReminderToolInput,
  output: RemoveReminderToolOutput,
  async run(tool, { idempotencyKey, ref, reminderId }) {
    const task = taskAt(await resolveTasks(tool, [ref]), 0);
    const { response, replayed } = await tool.core.agentRemoveReminder(tool.ctx, task.id, { reminderId }, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { ...response, replayed, trace_id: traceId };
  },
});
