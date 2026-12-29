import { describe, expect, it } from 'vitest';
import {
  CHAT_EDITS_PER_ANSWER_MAX,
  CHAT_HIERARCHY_NODES_MAX,
  CHAT_STRUCTURE_ACTIONS,
  CHAT_STRUCTURE_NODE_KINDS,
  ChatCreateFolderInput,
  ChatCreateListInput,
  ChatHierarchyNode,
  ChatHierarchyOutput,
  ChatListDocsInput,
  ChatListHierarchyInput,
  ChatMessageOutput,
  ChatMoveDocInput,
  ChatMoveFolderInput,
  ChatMoveListInput,
  ChatPart,
  ChatReorderSpaceInput,
  ChatStructureAction,
  ChatStructureRequest,
  ChatUndoStructureActionResponse,
} from './index.ts';

const SPACE = '019a0000-0000-7000-8000-000000001001';
const OTHER_SPACE = '019a0000-0000-7000-8000-000000001002';
const FOLDER = '019a0000-0000-7000-8000-000000002001';
const PARENT = '019a0000-0000-7000-8000-000000002002';
const LIST = '019a0000-0000-7000-8000-000000003001';
const ACTION = '019a0000-0000-7000-8000-000000004001';
const MESSAGE = '019a0000-0000-7000-8000-000000005001';

const CARD = {
  actionId: ACTION,
  action: 'move_list',
  nodeKind: 'list',
  nodeId: LIST,
  ref: null,
  name: 'Shopping',
  from: ['Home'],
  to: ['Home', 'Construction'],
  reordered: false,
  state: 'applied',
  nodeState: 'active',
} as const;

describe('Brain structure contract', () => {
  it('[contracts:brain-structure] the six actions and the four node kinds have the agreed values', () => {
    expect(CHAT_STRUCTURE_ACTIONS).toEqual(['create_folder', 'create_list', 'move_folder', 'move_list', 'move_doc', 'reorder_space']);
    expect(CHAT_STRUCTURE_NODE_KINDS).toEqual(['folder', 'list', 'doc', 'space']);
  });

  it('[contracts:brain-structure] the create inputs: the parent absent becomes null, and an AI policy change is refused', () => {
    expect(ChatCreateFolderInput.parse({ name: ' Construction ', spaceId: SPACE })).toEqual({ name: 'Construction', spaceId: SPACE, parentFolderId: null });
    expect(ChatCreateFolderInput.parse({ name: 'Construction', spaceId: SPACE, parentFolderId: PARENT }).parentFolderId).toBe(PARENT);
    expect(ChatCreateFolderInput.safeParse({ name: '', spaceId: SPACE }).success).toBe(false);
    expect(ChatCreateFolderInput.safeParse({ name: 'Construction', spaceId: SPACE, aiPolicyChange: null }).success).toBe(false);
    expect(ChatCreateListInput.parse({ name: 'Shopping', spaceId: SPACE })).toEqual({ name: 'Shopping', spaceId: SPACE, folderId: null });
    expect(ChatCreateListInput.safeParse({ name: 'Shopping', spaceId: 'Home' }).success).toBe(false);
  });

  it('[contracts:brain-structure] the move inputs: neighbors absent become null, no aiPolicyChange, the doc by ref', () => {
    expect(ChatMoveFolderInput.parse({ folderId: FOLDER, spaceId: SPACE, parentFolderId: null })).toEqual({
      folderId: FOLDER,
      spaceId: SPACE,
      parentFolderId: null,
      beforeFolderId: null,
      afterFolderId: null,
    });
    expect(ChatMoveFolderInput.safeParse({ folderId: FOLDER, spaceId: SPACE }).success).toBe(false);
    expect(
      ChatMoveFolderInput.safeParse({ folderId: FOLDER, spaceId: SPACE, parentFolderId: null, aiPolicyChange: { from: 'allowed', to: 'local_only' } }).success,
    ).toBe(false);
    expect(ChatMoveListInput.parse({ listId: LIST, spaceId: SPACE, folderId: FOLDER, beforeListId: null })).toEqual({
      listId: LIST,
      spaceId: SPACE,
      folderId: FOLDER,
      beforeListId: null,
      afterListId: null,
    });
    expect(ChatMoveListInput.safeParse({ listId: LIST, spaceId: SPACE, folderId: null, aiPolicyChange: null }).success).toBe(false);
    expect(ChatMoveDocInput.parse({ doc: 'DOC-3', location: { kind: 'list', id: LIST } })).toEqual({
      doc: 'DOC-3',
      location: { kind: 'list', id: LIST },
      beforeDoc: null,
      afterDoc: null,
    });
    expect(ChatMoveDocInput.parse({ doc: 'DOC-3', location: { kind: 'space', id: SPACE }, afterDoc: 'DOC-9' }).afterDoc).toBe('DOC-9');
    expect(ChatMoveDocInput.safeParse({ doc: LIST, location: { kind: 'list', id: LIST } }).success).toBe(false);
    expect(ChatMoveDocInput.safeParse({ doc: 'DOC-3', location: { kind: 'list', id: LIST }, beforeDoc: LIST }).success).toBe(false);
    expect(ChatReorderSpaceInput.parse({ spaceId: SPACE, beforeSpaceId: OTHER_SPACE })).toEqual({
      spaceId: SPACE,
      beforeSpaceId: OTHER_SPACE,
      afterSpaceId: null,
    });
    expect(ChatReorderSpaceInput.safeParse({ beforeSpaceId: OTHER_SPACE }).success).toBe(false);
    expect(ChatStructureRequest.parse({ action: 'reorder_space', spaceId: SPACE })).toEqual({ action: 'reorder_space', spaceId: SPACE, beforeSpaceId: null, afterSpaceId: null });
    expect(ChatStructureRequest.safeParse({ action: 'reorder_space', listId: LIST }).success).toBe(false);
    expect(ChatStructureRequest.safeParse({ action: 'archive_list', listId: LIST }).success).toBe(false);
  });

  it('[contracts:brain-structure] list_hierarchy takes no argument and returns the nodes with their path, at most the cap', () => {
    expect(ChatListHierarchyInput.parse({})).toEqual({});
    expect(ChatListHierarchyInput.safeParse({ spaceId: SPACE }).success).toBe(false);
    const node = { kind: 'folder', id: FOLDER, spaceId: SPACE, name: 'Construction', path: ['Home', 'Construction'] } as const;
    expect(ChatHierarchyNode.parse(node)).toEqual(node);
    expect(ChatHierarchyNode.parse({ ...node, localOnly: true }).localOnly).toBe(true);
    expect(ChatHierarchyNode.safeParse({ ...node, localOnly: false }).success).toBe(false);
    expect(ChatHierarchyNode.safeParse({ ...node, kind: 'doc' }).success).toBe(false);
    expect(ChatHierarchyNode.safeParse({ ...node, path: [] }).success).toBe(false);
    expect(ChatHierarchyOutput.parse({ nodes: [node], truncated: true }).truncated).toBe(true);
    expect(ChatHierarchyOutput.safeParse({ nodes: Array.from({ length: CHAT_HIERARCHY_NODES_MAX + 1 }, () => node), truncated: true }).success).toBe(false);
  });

  it('[contracts:brain-structure] list_docs takes a location and the order: recent by default, manual only with a location', () => {
    expect(ChatListDocsInput.parse({})).toEqual({ state: 'active', limit: 20, order: 'recent' });
    const location = { kind: 'folder', id: FOLDER } as const;
    expect(ChatListDocsInput.parse({ location, order: 'manual' })).toEqual({ state: 'active', limit: 20, location, order: 'manual' });
    const manualAlone = ChatListDocsInput.safeParse({ order: 'manual' });
    expect(manualAlone.success).toBe(false);
    expect(manualAlone.error?.issues[0]?.path).toEqual(['location']);
    expect(ChatListDocsInput.safeParse({ order: 'newest' }).success).toBe(false);
  });

  it('[contracts:brain-structure] the card: from and to as names, reordered, the states, and the ref only for a doc', () => {
    expect(ChatStructureAction.parse(CARD)).toEqual(CARD);
    const created = { ...CARD, action: 'create_folder', nodeKind: 'folder', from: null, to: ['Home'] };
    expect(ChatStructureAction.parse(created).from).toBeNull();
    const reordered = { ...CARD, action: 'reorder_space', nodeKind: 'space', from: null, to: null, reordered: true };
    expect(ChatStructureAction.parse(reordered).reordered).toBe(true);
    expect(ChatStructureAction.parse({ ...CARD, action: 'move_doc', nodeKind: 'doc', ref: 'DOC-4', nodeState: 'gone', state: 'undone' }).nodeState).toBe('gone');
    expect(ChatStructureAction.safeParse({ ...CARD, nodeState: 'deleted' }).success).toBe(false);
    expect(ChatStructureAction.safeParse({ ...CARD, state: 'pending' }).success).toBe(false);
    expect(ChatStructureAction.safeParse({ ...CARD, action: 'archive_list' }).success).toBe(false);
    expect(ChatStructureAction.safeParse({ ...CARD, to: [''] }).success).toBe(false);
    expect(ChatStructureAction.safeParse({ ...CARD, extra: 1 }).success).toBe(false);
  });

  it('[contracts:brain-structure] the structure_action part, the message with up to 10 actions and the undo response', () => {
    expect(ChatPart.parse({ type: 'structure_action', ...CARD })).toEqual({ type: 'structure_action', ...CARD });
    const message = { id: MESSAGE, role: 'assistant', status: 'done', markdown: 'Done.', createdAt: '2026-11-30T12:00:00.000Z', feedback: null };
    const ten = Array.from({ length: CHAT_EDITS_PER_ANSWER_MAX }, () => CARD);
    expect(ChatMessageOutput.parse({ ...message, structureActions: ten }).structureActions).toHaveLength(10);
    expect(ChatMessageOutput.safeParse({ ...message, structureActions: [...ten, CARD] }).success).toBe(false);
    const undone = { ...CARD, state: 'undone' } as const;
    expect(ChatUndoStructureActionResponse.parse({ action: undone })).toEqual({ action: undone });
    expect(ChatUndoStructureActionResponse.safeParse({ action: undone, extra: true }).success).toBe(false);
  });
});
