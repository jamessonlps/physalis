import {
  GetItemToolInput,
  GetItemToolResult,
  MCP_ATTACHMENTS_MAX,
  MCP_CHECKLIST_ITEMS_MAX,
  MCP_CHECKLIST_TEXT_MAX,
  MCP_CHECKLISTS_MAX,
  MCP_FIELDS_MAX,
  MCP_COMMENT_BODY_MAX,
  MCP_DOC_RESOURCE_PREFIX,
  MCP_LINKS_MAX,
  MCP_REFERENCES_MAX,
  MCP_REMINDERS_MAX,
  MCP_SUBTASK_LINKS_MAX,
  type Attachment,
  type Checklist,
  type Comment,
  type McpAttachment,
  type McpChecklistSummary,
  type McpComment,
  type McpItem,
  notFound,
  validation,
} from '@physalis/contracts';
import { DomainFailure } from '@physalis/core';
import { largestFitting } from '../budget.ts';
import { fitsLimit } from './collection.ts';
import { decodeMcpCursor, encodeMcpCursor } from '../cursors.ts';
import { defineTool, type ToolContext } from './define.ts';
import { readVisibleTask } from './task-access.ts';

function clip(text: string, max: number): string {
  const points = Array.from(text);
  return points.length <= max ? text : `${points.slice(0, max - 1).join('').trimEnd()}…`;
}

function summarizeChecklist(checklist: Checklist): McpChecklistSummary {
  return {
    id: checklist.id,
    title: checklist.title,
    total: checklist.items.length,
    closed: checklist.items.filter((item) => item.done).length,
    items: checklist.items.slice(0, MCP_CHECKLIST_ITEMS_MAX).map((item) => ({ id: item.id, text: clip(item.text, MCP_CHECKLIST_TEXT_MAX), done: item.done })),
  };
}

function summarizeComment(comment: Comment): McpComment {
  const points = Array.from(comment.bodyMd);
  return {
    id: comment.id,
    author: comment.author,
    bodyMd: points.slice(0, MCP_COMMENT_BODY_MAX).join(''),
    truncated: points.length > MCP_COMMENT_BODY_MAX,
    createdAt: comment.createdAt,
    editedAt: comment.editedAt,
  };
}

function toMcpAttachment({ id, file, author, createdAt }: Attachment): McpAttachment {
  return { id, file, author, createdAt };
}

async function readDoc(tool: ToolContext, ref: string) {
  const { core, ctx } = tool;
  const doc = await core.getDoc(ctx, ref);
  const { items: rawAttachments } = await core.listItemAttachments(ctx, doc.id);
  const references = await core.listDocReferences(ctx, doc.id, { limit: MCP_REFERENCES_MAX });
  const item = {
    id: doc.id,
    ref: doc.ref,
    title: doc.title,
    location: doc.location,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    resource: `${MCP_DOC_RESOURCE_PREFIX}${doc.ref}`,
    attachments: rawAttachments.slice(0, MCP_ATTACHMENTS_MAX).map(toMcpAttachment),
    references: { total: references.total, items: references.items },
  };
  return { doc: item, trace_id: ctx.traceId };
}

async function readTask(tool: ToolContext, locator: string, cursor: string | undefined) {
  const { core, ctx } = tool;
  const task = await readVisibleTask(tool, locator);
  const scope = { kind: 'item', taskId: task.id, revision: task.revision } as const;
  const offset = cursor === undefined ? 0 : decodeMcpCursor(cursor, scope);
  const { items: tags } = await core.listTaskTags(ctx, task.id);
  const children = await core.listSubtasks(ctx, task.id);
  const subtasks = { total: children.items.length, closed: children.items.filter((child) => child.statusGroup === 'closed').length };
  const subtaskLinks = children.items
    .slice(0, MCP_SUBTASK_LINKS_MAX)
    .map(({ id, ref, title, statusGroup }) => ({ id, ref, title, statusGroup }));
  const content = await core.getTaskContentSummary(ctx, task.id);
  const { items: reachableLinks } = await core.listTaskLinks(ctx, task.id);
  const { recurrence } = await core.getTaskRecurrence(ctx, task.id);
  const reminders = await core.listTaskReminderSummaries(ctx, task.id);
  const { items: rawAttachments } = await core.listItemAttachments(ctx, task.id);
  const docs = await core.listTaskDocs(ctx, task.id, { limit: MCP_REFERENCES_MAX });
  const extras = {
    checklists: content.checklists.slice(0, MCP_CHECKLISTS_MAX).map(summarizeChecklist),
    fields: content.fields.slice(0, MCP_FIELDS_MAX),
    comments: { total: content.comments.total, latest: content.comments.latest.map(summarizeComment) },
    links: { total: reachableLinks.length, items: reachableLinks.slice(0, MCP_LINKS_MAX) },
    docs: { total: docs.total, items: docs.items },
    recurrence,
    reminders: reminders.slice(0, MCP_REMINDERS_MAX),
    attachments: rawAttachments.slice(0, MCP_ATTACHMENTS_MAX).map(toMcpAttachment),
  };
  const description = Array.from(task.descriptionMd);
  const remaining = Math.max(description.length - offset, 0);
  const render = (count: number) => {
    const item: McpItem = {
      id: task.id,
      ref: task.ref,
      title: task.title,
      listId: task.listId,
      parentTaskId: task.parentTaskId,
      statusId: task.statusId,
      taskType: task.taskType,
      priority: task.priority,
      startDate: task.startDate,
      dueDate: task.dueDate,
      assigneeActorId: task.assigneeActorId,
      estimateMinutes: task.estimateMinutes,
      revision: task.revision,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      descriptionMd: description.slice(offset, offset + count).join(''),
      descriptionOffset: offset,
      descriptionLength: description.length,
    };
    const nextCursor = offset + count < description.length ? encodeMcpCursor(scope, offset + count) : null;
    return { item, subtasks, tags, subtaskLinks, ...extras, nextCursor, trace_id: ctx.traceId };
  };
  const count = largestFitting(Math.min(1, remaining), remaining, (n) => fitsLimit(tool, render(n)));
  return render(count);
}

function isNotFound(error: unknown, resource: 'task' | 'doc'): boolean {
  return error instanceof DomainFailure && error.error.kind === 'not_found' && error.error.resource === resource;
}

async function readById(tool: ToolContext, id: string, cursor: string | undefined) {
  try {
    return await readTask(tool, id, cursor);
  } catch (error) {
    if (!isNotFound(error, 'task')) throw error;
  }
  let item: Awaited<ReturnType<typeof readDoc>>;
  try {
    item = await readDoc(tool, id);
  } catch (error) {
    throw isNotFound(error, 'doc') ? new DomainFailure(notFound('task')) : error;
  }
  if (cursor !== undefined) throw new DomainFailure(validation([{ path: ['arguments', 'cursor'], code: 'custom' }]));
  return item;
}

export const getItemTool = defineTool({
  name: 'get_item',
  title: 'Read a task or a doc',
  description:
    'Reads a task or a doc by its ref (TASK-12, DOC-7) or by its id (UUID): ref and id take the same, an id or a ref (ref is the recommended one, id stays for compatibility), and exactly one of the two is given. ' +
    'For a task: metadata, revision (use it as expectedRevision in update_task and in the content tools), ' +
    'the parent task link, the tags (tags: id, name and color, in the order they were applied), the subtasks and the Markdown description. ' +
    'The subtasks come in the same format as list_tasks, subtasks { total, closed }, and subtaskLinks carries the links of the first ones (up to 50). ' +
    'It also summarizes the content: checklists (up to 10, each with id, total, closed and the items: id, text and done, up to 50; the ids are used by update_checklist), ' +
    'fields (the custom fields active in the task list: id, name, type, options with id and label in a dropdown, and the current value, null when empty; the ids are used by set_task_fields), comments (the total and the latest 5, ' +
    'from oldest to newest, with the text cut at 500 characters and truncated saying whether it was cut) and links (the manual links blocks, blocked_by and related, ' +
    'up to 20, only those to tasks the places of your connection reach, each with its link id for unlink_tasks; mentions in the text are in get_context), docs (the docs the task references, within your reach: ' +
    'linked on purpose with link_doc (linkId, for unlink_doc), cited in the text of the task or citing it; the first 20 with origins (linked, mentions, mentioned_by), and total counts all of them: list_references reads the rest), recurrence (the rule, or null when the task does not repeat; set_task_recurrence changes it), ' +
    'reminders (up to 20, not removed: id, trigger, fireAt and state; add_reminder and remove_reminder change them) ' +
    'and attachments (up to 50: id, file ref, name, mimeType, sizeBytes, author and createdAt; attach_file, detach_file, upload_attachment and begin_upload change them; read_attachment reads the text of a file and begin_download gives a single-use URL for its bytes). ' +
    'For a doc: ref, title, location, dates, active attachments, references (the tasks linked to it on purpose, the tasks and docs that cite it and the docs it cites, within your reach: the first 20 with origins, total counts all of them, list_references reads the rest) ' +
    'and the address of the resource app://doc/DOC-7, without the text (the text is read through the resource, with ?offset= to continue). ' +
    'It only sees what the places of your connection reach; an archived or deleted task or doc, or one outside your reach, is not_found. ' +
    'Long descriptions come cut at the size limit: descriptionOffset and descriptionLength say which part came, and when nextCursor is not null, repeat the call with it as cursor to continue from where the description stopped (the cursor only applies to a task). ' +
    'Read: always allowed inside the places of your connection.',
  readOnly: true,
  input: GetItemToolInput,
  output: GetItemToolResult,
  async run(tool, args) {
    if (args.kind === 'doc') return readDoc(tool, args.locator);
    if (args.kind === 'id') return readById(tool, args.locator, args.cursor);
    return readTask(tool, args.locator, args.cursor);
  },
});
