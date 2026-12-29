import {
  MoveDocToolInput,
  MoveDocToolOutput,
  MoveFolderToolInput,
  MoveFolderToolOutput,
  MoveListToolInput,
  MoveListToolOutput,
  ReorderSpaceToolInput,
  ReorderSpaceToolOutput,
} from '@physalis/contracts';
import { defineTool } from './define.ts';

const MOVE_RULES =
  'Write: requires the structure:write permission of your connection. ' +
  'The node must be inside the places of your connection (otherwise not_found, as if it did not exist); where it goes must also be inside one of the places, and never in a "Local only" space: otherwise forbidden, and nothing is written. ' +
  'A destination that does not exist is not_found. ' +
  'The neighbors (before and after) are the siblings of the destination as they show in the sidebar: with only the before one, the node goes right after it; with only the after one, right before it; with neither, at the end. A neighbor that is not a sibling there, or the node itself, is conflict order. ' +
  'The same place and the same order change nothing: changed false, no history entry. ' +
  'Takes an idempotency key: repeating the same request with the same key returns the stored response, with no new effect.';

export const moveFolderTool = defineTool({
  name: 'move_folder',
  title: 'Move a folder',
  description:
    'Moves a folder (id, from list_hierarchy) with its whole subtree (subfolders, lists, tasks and docs) to a space (spaceId) and a parent folder in it (parentFolderId; null for the first level of the space), among the folders of that level (beforeFolderId and afterFolderId), also to another space. ' +
    'The parent must be in the given space (otherwise validation folder_outside_space), never the folder itself or a folder below it (validation folder_cycle), and the subtree must fit in 4 folder levels (validation folder_too_deep). ' +
    MOVE_RULES,
  readOnly: false,
  input: MoveFolderToolInput,
  output: MoveFolderToolOutput,
  async run(tool, { idempotencyKey, id, ...request }) {
    const { response, replayed } = await tool.core.agentMoveFolder(tool.ctx, id, request, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { ...response, replayed, trace_id: traceId };
  },
});

export const moveListTool = defineTool({
  name: 'move_list',
  title: 'Move a list',
  description:
    'Moves a list (id, from list_hierarchy) with its tasks, statuses and docs to a space (spaceId) and a folder in it (folderId; null directly in the space), among the lists there (beforeListId and afterListId), also to another space. ' +
    'The folder must be in the given space (otherwise validation folder_outside_space). ' +
    MOVE_RULES,
  readOnly: false,
  input: MoveListToolInput,
  output: MoveListToolOutput,
  async run(tool, { idempotencyKey, id, ...request }) {
    const { response, replayed } = await tool.core.agentMoveList(tool.ctx, id, request, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { ...response, replayed, trace_id: traceId };
  },
});

export const moveDocTool = defineTool({
  name: 'move_doc',
  title: 'Move a doc',
  description:
    'Moves a doc (doc: the id or the ref DOC-12) to a space, a folder or a list (location, kind and id), among the docs there (beforeDocId and afterDocId: the id or the ref, DOC-7, of docs of that place, as list_docs with order manual lists them), also to another space. ' +
    'To put a doc at the start, send afterDocId = the first doc of list_docs with order manual for that location; if the first one is the doc itself, it is already at the start. The text and the revision of the doc do not change. ' +
    MOVE_RULES,
  readOnly: false,
  input: MoveDocToolInput,
  output: MoveDocToolOutput,
  async run(tool, { idempotencyKey, doc, ...request }) {
    const { response, replayed } = await tool.core.agentMoveDoc(tool.ctx, doc, request, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { ...response, replayed, trace_id: traceId };
  },
});

export const reorderSpaceTool = defineTool({
  name: 'reorder_space',
  title: 'Reorder a space',
  description:
    'Puts a space (id, from list_hierarchy) in another place among the spaces of the workspace (beforeSpaceId and afterSpaceId, as list_hierarchy orders them). ' +
    'Reordering spaces touches the whole workspace: it needs the whole workspace as a place of your connection (otherwise forbidden, even when the space itself is a place). A "Local only" space is not a neighbor for you: naming one is conflict order. ' +
    MOVE_RULES,
  readOnly: false,
  input: ReorderSpaceToolInput,
  output: ReorderSpaceToolOutput,
  async run(tool, { idempotencyKey, id, ...request }) {
    const { response, replayed } = await tool.core.agentReorderSpace(tool.ctx, id, request, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { ...response, replayed, trace_id: traceId };
  },
});
