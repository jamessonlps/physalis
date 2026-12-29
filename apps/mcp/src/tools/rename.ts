import {
  RenameDocToolInput,
  RenameDocToolOutput,
  RenameFolderToolInput,
  RenameFolderToolOutput,
  RenameListToolInput,
  RenameListToolOutput,
  RenameSpaceToolInput,
  RenameSpaceToolOutput,
} from '@physalis/contracts';
import { defineTool } from './define.ts';

const RENAME_RULES =
  'Write: requires the structure:write permission of your connection (rename_doc: docs:write). ' +
  'The target must be inside one of the places of your connection (a place itself counts, but one of its ancestors does not): outside them it is not_found, as if it did not exist; ' +
  'in a "Local only" space it is forbidden. ' +
  'An archived target is not_found. A name equal to the current one changes nothing: no history entry. ' +
  'Only the name changes: moving and reordering a space, a folder, a list or a doc have their own tools (move_folder, move_list, move_doc and reorder_space); archiving and deleting a space, a folder or a list do not exist for you (archiving, deleting and restoring a doc have their own tools), and moving tasks goes through propose_plan. ' +
  'Takes an idempotency key: repeating the same request with the same key returns the stored response, with no new effect.';

export const renameSpaceTool = defineTool({
  name: 'rename_space',
  title: 'Rename a space',
  description: `Renames a space (id, from list_hierarchy) to a new name (name, 1 to 200 characters, trimmed, as when the person creates one). ${RENAME_RULES}`,
  readOnly: false,
  input: RenameSpaceToolInput,
  output: RenameSpaceToolOutput,
  async run(tool, { idempotencyKey, id, name }) {
    const { response, replayed } = await tool.core.agentRenameSpace(tool.ctx, id, { name }, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { id: response.id, name: response.name, replayed, trace_id: traceId };
  },
});

export const renameFolderTool = defineTool({
  name: 'rename_folder',
  title: 'Rename a folder',
  description: `Renames a folder (id, from list_hierarchy) to a new name (name, 1 to 200 characters, trimmed, as when the person creates one). ${RENAME_RULES}`,
  readOnly: false,
  input: RenameFolderToolInput,
  output: RenameFolderToolOutput,
  async run(tool, { idempotencyKey, id, name }) {
    const { response, replayed } = await tool.core.agentRenameFolder(tool.ctx, id, { name }, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { id: response.id, name: response.name, replayed, trace_id: traceId };
  },
});

export const renameListTool = defineTool({
  name: 'rename_list',
  title: 'Rename a list',
  description: `Renames a list (id, from list_hierarchy) to a new name (name, 1 to 200 characters, trimmed, as when the person creates one). The statuses and the tasks of the list stay as they are. ${RENAME_RULES}`,
  readOnly: false,
  input: RenameListToolInput,
  output: RenameListToolOutput,
  async run(tool, { idempotencyKey, id, name }) {
    const { response, replayed } = await tool.core.agentRenameList(tool.ctx, id, { name }, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { id: response.id, name: response.name, replayed, trace_id: traceId };
  },
});

export const renameDocTool = defineTool({
  name: 'rename_doc',
  title: 'Rename a doc',
  description:
    'Renames a doc (doc: the id or the ref DOC-12) to a new title (title, 1 to 500 characters, trimmed, as when the person renames one). The text of the doc is never touched, and a new title raises the doc revision by 1; the response carries it. ' +
    `The doc is inside the root when its location (space, folder or list) is. ${RENAME_RULES}`,
  readOnly: false,
  input: RenameDocToolInput,
  output: RenameDocToolOutput,
  async run(tool, { idempotencyKey, doc, title }) {
    const { response, replayed } = await tool.core.agentRenameDoc(tool.ctx, doc, { title }, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { id: response.id, ref: response.ref, title: response.title, revision: response.revision, replayed, trace_id: traceId };
  },
});
