import {
  AddCommentToolInput,
  AddCommentToolOutput,
  AppendToDocToolInput,
  AppendToDocToolOutput,
  CreateDocToolInput,
  CreateDocToolOutput,
  CreateFolderToolInput,
  CreateFolderToolOutput,
  CreateListToolInput,
  CreateListToolOutput,
  CreateSpaceToolInput,
  CreateSpaceToolOutput,
  CreateTaskToolInput,
  CreateTaskToolOutput,
  EditDocToolInput,
  EditDocToolOutput,
  UpdateTaskToolInput,
  UpdateTaskToolOutput,
} from '@physalis/contracts';
import { defineTool, needsScope } from './define.ts';
import { resolveTasks, taskAt } from './task-access.ts';

const IDEMPOTENT = 'Takes an idempotency key: repeating the same request with the same key returns the stored response, with no new effect.';

export const createSpaceTool = defineTool({
  name: 'create_space',
  title: 'Create space',
  description: `Creates a space at the end of the workspace hierarchy (name only). ${needsScope('structure:write')}${IDEMPOTENT}`,
  readOnly: false,
  input: CreateSpaceToolInput,
  output: CreateSpaceToolOutput,
  async run(tool, { idempotencyKey, ...input }) {
    const { response, replayed } = await tool.core.createSpace(tool.ctx, input, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { id: response.id, replayed, trace_id: traceId };
  },
});

export const createFolderTool = defineTool({
  name: 'create_folder',
  title: 'Create folder',
  description:
    'Creates a folder in a space (spaceId) of the workspace, either at the first level of the space or inside a parent folder (parentFolderId) of the same space, ' +
    'after the other folders of that level. Folders nest up to 4 levels (Space › Folder › Subfolder › Subfolder › Subfolder › List): a parent already at the 4th level ' +
    'is validation with the code folder_too_deep, and a parent in another space is validation folder_outside_space; a parent that does not exist or is archived is not_found. ' +
    'A space or a parent outside the places of your connection is not_found, the same as one that does not exist (nothing is written). ' +
    `${needsScope('structure:write')}${IDEMPOTENT}`,
  readOnly: false,
  input: CreateFolderToolInput,
  output: CreateFolderToolOutput,
  async run(tool, { idempotencyKey, ...input }) {
    const { response, replayed } = await tool.core.createFolder(tool.ctx, input, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { id: response.id, replayed, trace_id: traceId };
  },
});

export const createListTool = defineTool({
  name: 'create_list',
  title: 'Create list',
  description:
    'Creates a list in a space (spaceId), either directly in it or inside a folder (folderId, at any level) of the same space; it starts with the three default statuses. ' +
    `${needsScope('structure:write')}${IDEMPOTENT}`,
  readOnly: false,
  input: CreateListToolInput,
  output: CreateListToolOutput,
  async run(tool, { idempotencyKey, ...input }) {
    const { response, replayed } = await tool.core.createList(tool.ctx, input, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { id: response.id, replayed, trace_id: traceId };
  },
});

export const createTaskTool = defineTool({
  name: 'create_task',
  title: 'Create task',
  description:
    'Creates a task in a list (listId): title, Markdown description, status, parent task, type, priority, dates, assignee and estimate. ' +
    'Without a status, it starts in the default status of the list not_started group. The parent task (parentTaskId: its id or its ref, TASK-12) must be in the same list, not archived and ' +
    'top-level: a subtask has a single level, and a parent that is already a subtask is validation with the code parent_is_subtask. ' +
    'Stable source (source: { system: "obsidian", account: the vault name, externalId: the note path }): the same source never duplicates; if an item with it already exists, the response is that item (replayed true, ' +
    'no new effect, and the existing title, text and tags are not changed), so replayed true on a call with source means an item with this source already existed (or the same idempotency key already created it). An item of another type with the source is validation with the code source_in_use; ' +
    'an archived item holds the source (validation source_archived: the person restores it in "Archived" before importing again), and so does a task in the trash (validation source_in_trash: the person restores it from "Trash" before importing again). ' +
    'Tags by name (tags): the ones that do not exist are created (gray) and applied in the given order; on a duplicate, they are not applied. ' +
    `${needsScope('tasks:write')}${IDEMPOTENT}`,
  readOnly: false,
  input: CreateTaskToolInput,
  output: CreateTaskToolOutput,
  async run(tool, { idempotencyKey, ...input }) {
    const { response, replayed } = await tool.core.createTask(tool.ctx, input, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { id: response.id, ref: response.ref, revision: response.revision, replayed, trace_id: traceId };
  },
});

export const updateTaskTool = defineTool({
  name: 'update_task',
  title: 'Update task',
  description:
    'Updates fields of a task (taskId: its id or its ref, TASK-12) with the revision you read (expectedRevision): only title, description, status, priority, type, ' +
    'dates, assignee and estimate, and nothing outside that list; moving and archiving tasks only exist through propose_plan, and reordering tasks does not exist. ' +
    'A revision different from the current one is a conflict with reason revision, and nothing is written: read the task again. ' +
    `${needsScope('tasks:write')}${IDEMPOTENT}`,
  readOnly: false,
  input: UpdateTaskToolInput,
  output: UpdateTaskToolOutput,
  async run(tool, { idempotencyKey, ...input }) {
    const { response, replayed } = await tool.core.updateTask(tool.ctx, input, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { id: response.id, ref: response.ref, revision: response.revision, spawnedRef: response.spawnedRef, replayed, trace_id: traceId };
  },
});

export const addCommentTool = defineTool({
  name: 'add_comment',
  title: 'Comment on a task',
  description:
    'Writes a Markdown comment (bodyMd) on a task (taskId: its id or its ref, TASK-12), with you as the author, in your work period; the response carries the comment id and the task id and ref (taskRef). ' +
    'Only the person edits or deletes comments: here you can only create. Commenting does not change the task revision (the update_task expectedRevision remains valid). ' +
    'A task outside the places of your connection is not_found; an archived task is validation with the code task_archived. ' +
    `${needsScope('tasks:write')}${IDEMPOTENT}`,
  readOnly: false,
  input: AddCommentToolInput,
  output: AddCommentToolOutput,
  async run(tool, { idempotencyKey, taskId, bodyMd }) {
    const { core, ctx } = tool;
    const { response, replayed } = await core.addAgentComment(ctx, taskId, { bodyMd }, idempotencyKey, tool.now);
    const task = taskAt(await resolveTasks(tool, [response.taskId]), 0);
    const traceId = ctx.traceId;
    return { id: response.id, taskId: response.taskId, taskRef: task.ref, replayed, trace_id: traceId };
  },
});

export const createDocTool = defineTool({
  name: 'create_doc',
  title: 'Create doc',
  description:
    'Creates a doc (Markdown text) in a space, a folder or a list: title, location (location: { kind: "space" | "folder" | "list", id }) ' +
    'and the initial text (contentMd, up to 1 MiB, empty if absent). The doc starts with the text already in it; to append to the end use append_to_doc, ' +
    'and to replace or delete existing text use edit_doc. A location outside the places of your connection is not_found, the same as one that does not exist. ' +
    'Stable source (source: { system: "obsidian", account: the vault name, externalId: the note path }): the same source never duplicates; if a doc with it already exists, the response is that doc (replayed true, ' +
    'no new effect, and the existing title, text and tags are not changed), so replayed true on a call with source means an item with this source already existed (or the same idempotency key already created it). An item of another type with the source is validation with the code source_in_use; ' +
    'an archived item holds the source (validation source_archived: the person restores it in "Archived" before importing again), and so does a doc in the trash (validation source_in_trash: the person restores it from "Trash" before importing again). ' +
    'Tags by name (tags): the ones that do not exist are created (gray) and applied in the given order; on a duplicate, they are not applied. ' +
    `${needsScope('docs:write')}${IDEMPOTENT}`,
  readOnly: false,
  input: CreateDocToolInput,
  output: CreateDocToolOutput,
  async run(tool, { idempotencyKey, ...input }) {
    const { response, replayed } = await tool.core.createAgentDoc(tool.ctx, input, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { id: response.id, ref: response.ref, revision: response.revision, replayed, trace_id: traceId };
  },
});

export const appendToDocTool = defineTool({
  name: 'append_to_doc',
  title: 'Append to a doc',
  description:
    'Appends Markdown (contentMd, not empty) to the end of a doc (doc: the id or the ref DOC-12). It only appends: to replace or delete what is already in the doc, use edit_doc. ' +
    'The operation is asynchronous: the response has status queued and the operationId, and the text only appears in the doc after the ' +
    'collaboration server applies it; to check, read the resource app://doc/DOC-12. If the doc would go over 1 MiB with the new text, it is validation with the ' +
    'code too_big. A doc outside the places of your connection, archived or deleted is not_found. ' +
    'Undoing the work period takes the appended text out again, except the passages the person changed afterwards; list_doc_versions and get_doc_version show the versions of the doc. ' +
    `${needsScope('docs:write')}${IDEMPOTENT}`,
  readOnly: false,
  input: AppendToDocToolInput,
  output: AppendToDocToolOutput,
  async run(tool, { idempotencyKey, doc, contentMd }) {
    const { core, ctx } = tool;
    const { response, replayed } = await core.appendToDoc(ctx, doc, { contentMd }, idempotencyKey, tool.now);
    const traceId = ctx.traceId;
    return { id: response.id, ref: response.ref, operationId: response.operationId, status: response.status, replayed, trace_id: traceId };
  },
});

export const editDocTool = defineTool({
  name: 'edit_doc',
  title: 'Edit a doc',
  description:
    'Replaces or deletes existing Markdown inside a doc (doc: the id or the ref DOC-12). ' +
    'Pass either edits (preferred for targeted edits: ordered array of { oldText, newText, replaceAll? }, where newText: "" deletes oldText and replaceAll defaults to false) ' +
    'or contentMd (full Markdown replacement for the entire doc, or "" to clear it). contentMd drops everything you do not send: ' +
    'read the whole resource app://doc/DOC-12 first, following ?offset= until the end, or use edits. ' +
    'Pre-validates against the current doc Markdown plus queued operations (text_not_found, ambiguous_match, too_big, and no_change ' +
    'when the edit would leave the doc as it is). Every edit makes a version of the doc (list_doc_versions and get_doc_version read them), and undoing the work period brings back the text written in it, except the passages the person changed afterwards. You cannot restore a version: to bring a text back, rewrite it with edit_doc. ' +
    'The operation is asynchronous: the response has status queued and the operationId, and the change appears after the ' +
    'collaboration server applies it; to check, read the resource app://doc/DOC-12. A doc outside the places of your connection, archived or deleted is not_found. ' +
    `${needsScope('docs:write')}${IDEMPOTENT}`,
  readOnly: false,
  input: EditDocToolInput,
  output: EditDocToolOutput,
  async run(tool, { idempotencyKey, doc, edits, contentMd }) {
    const { core, ctx } = tool;
    const body = { ...(edits === undefined ? {} : { edits }), ...(contentMd === undefined ? {} : { contentMd }) };
    const { response, replayed } = await core.editDoc(ctx, doc, body, idempotencyKey, tool.now);
    const traceId = ctx.traceId;
    return { id: response.id, ref: response.ref, operationId: response.operationId, status: response.status, replayed, trace_id: traceId };
  },
});
