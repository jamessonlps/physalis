import {
  SetTaskFieldsToolInput,
  SetTaskFieldsToolOutput,
  SetTaskParentToolInput,
  SetTaskParentToolOutput,
  SetTaskTagsToolInput,
  SetTaskTagsToolOutput,
  UpdateChecklistToolInput,
  UpdateChecklistToolOutput,
} from '@physalis/contracts';
import { defineTool } from './define.ts';
import { resolveTasks, taskAt } from './task-access.ts';

const CONTENT_RULES =
  'Write: requires the tasks:write permission of your connection. ' +
  'Takes the task revision you read (expectedRevision); a revision different from the current one is a conflict with reason revision, and nothing is written: read the task again. ' +
  'What the revision protects: it goes up with writes to the task core (title, description, status, dates and the like), with these four tools, with move, archive and reparent; ' +
  'the person edits to tags, fields and checklists do not raise it, so expectedRevision does not detect a person edit to those three things made after your read: read get_item again before deciding based on what you read. ' +
  'When something changes, the revision goes up by 1 and the response carries the new one; with no change, nothing is written. A task outside the places of your connection is not_found, in a "Local only" space it is forbidden, and an archived one is validation with the code task_archived. ' +
  'Takes an idempotency key: repeating the same request with the same key returns the stored response, with no new effect.';

export const setTaskTagsTool = defineTool({
  name: 'set_task_tags',
  title: 'Add and remove task tags',
  description:
    'Adds (add) and removes (remove) tags of a task by id or ref (ref: the id (UUID) or TASK-12), by name and case-insensitively: add and remove are lists of names, at least one name in total, and the same name cannot be in both. ' +
    'A name that does not exist in the workspace is created as a new tag, in gray; removing a tag the task does not have is not an error. The tags that come in go to the end, in the requested order. ' +
    `The response carries the task tags as they ended up. ${CONTENT_RULES}`,
  readOnly: false,
  input: SetTaskTagsToolInput,
  output: SetTaskTagsToolOutput,
  async run(tool, { idempotencyKey, ref, expectedRevision, add, remove }) {
    const task = taskAt(await resolveTasks(tool, [ref]), 0);
    const { response, replayed } = await tool.core.agentSetTaskTags(tool.ctx, task.id, { expectedRevision, ...(add === undefined ? {} : { add }), ...(remove === undefined ? {} : { remove }) }, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { ...response, replayed, trace_id: traceId };
  },
});

export const setTaskFieldsTool = defineTool({
  name: 'set_task_fields',
  title: 'Fill in task custom fields',
  description:
    'Writes the value of custom fields of a task by id or ref (ref: the id (UUID) or TASK-12): values is a list of 1 to 50 changes { fieldId, value }, with the fieldId and the options from get_item (fields). ' +
    'The value follows the field type, as on screen: text (up to 1000 characters), number, date (YYYY-MM-DD) or, in a dropdown, the option id; null clears the field. ' +
    'The field must be active in the task list; an invalid value (validation, pointing at values[i]) fails the whole request, with nothing written, and the same field cannot repeat. ' +
    `The response carries the task values as they ended up. ${CONTENT_RULES}`,
  readOnly: false,
  input: SetTaskFieldsToolInput,
  output: SetTaskFieldsToolOutput,
  async run(tool, { idempotencyKey, ref, expectedRevision, values }) {
    const task = taskAt(await resolveTasks(tool, [ref]), 0);
    const { response, replayed } = await tool.core.agentSetTaskFields(tool.ctx, task.id, { expectedRevision, values }, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { ...response, replayed, trace_id: traceId };
  },
});

export const updateChecklistTool = defineTool({
  name: 'update_checklist',
  title: 'Edit task checklists',
  description:
    'Edits the checklists of a task by id or ref (ref: the id (UUID) or TASK-12) with up to 50 operations (ops), applied in order, all or nothing (the first invalid one fails the request, pointing at ops[i]): ' +
    'create_checklist { name }; add_item { checklistId or checklistName, text } (the item starts unchecked, at the end; checklistName finds the task checklist by title, including one created earlier in this same call); ' +
    'rename_item { itemId, text }; set_item_checked { itemId, checked }. The checklist and item ids come from get_item. It does not delete an item or a checklist: that is up to the person. ' +
    `The response carries, per operation, the checklist and the item (to use in the next calls) and whether anything changed. ${CONTENT_RULES}`,
  readOnly: false,
  input: UpdateChecklistToolInput,
  output: UpdateChecklistToolOutput,
  async run(tool, { idempotencyKey, ref, expectedRevision, ops }) {
    const task = taskAt(await resolveTasks(tool, [ref]), 0);
    const { response, replayed } = await tool.core.agentUpdateChecklist(tool.ctx, task.id, { expectedRevision, ops }, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { ...response, replayed, trace_id: traceId };
  },
});

export const setTaskParentTool = defineTool({
  name: 'set_task_parent',
  title: 'Make a task a subtask of another',
  description:
    'Makes a task (ref) a subtask of another (parentRef), each by its id (UUID) or its ref (TASK-12), or returns it to the top level of the list (parentRef null). ' +
    'Only within the same list, with a top-level, non-archived parent (a subtask has a single level), and the task must have no subtasks of its own to become a subtask; a parent from another list is validation with the code parent_outside_list: ' +
    'to move between lists, use propose_plan. The task goes to the end of its siblings at the new level; only its own revision goes up. ' +
    CONTENT_RULES,
  readOnly: false,
  input: SetTaskParentToolInput,
  output: SetTaskParentToolOutput,
  async run(tool, { idempotencyKey, ref, expectedRevision, parentRef }) {
    const tasks = await resolveTasks(tool, parentRef === null ? [ref] : [ref, parentRef]);
    const task = taskAt(tasks, 0);
    const parent = parentRef === null ? null : taskAt(tasks, 1);
    const { response, replayed } = await tool.core.agentSetTaskParent(tool.ctx, task.id, { expectedRevision, parentTaskId: parent === null ? null : parent.id }, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { ...response, replayed, trace_id: traceId };
  },
});
