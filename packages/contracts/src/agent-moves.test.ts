import { describe, expect, it } from 'vitest';
import {
  AgentMoveDocInput,
  AgentMoveFolderInput,
  AgentMoveListInput,
  AgentReorderSpaceInput,
  ListDocsToolInput,
  MCP_TOOL_NAMES,
  MoveDocToolInput,
  MoveDocToolOutput,
  MoveFolderToolInput,
  MoveFolderToolOutput,
  MoveListToolInput,
  MoveListToolOutput,
  ReorderSpaceToolInput,
  ReorderSpaceToolOutput,
  SESSION_WRITE_OPERATIONS,
  SessionWrite,
  UNDO_REASONS,
  UndoAgentSessionPreview,
  UndoDetail,
  UndoMove,
} from './index.ts';

const SPACE = '019a0000-0000-7000-8000-000000003700';
const FOLDER = '019a0000-0000-7000-8000-000000003701';
const LIST = '019a0000-0000-7000-8000-000000003702';
const DOC = '019a0000-0000-7000-8000-000000003703';
const OTHER = '019a0000-0000-7000-8000-000000003704';
const TRACE_ID = 'c'.repeat(32);
const KEY = 'move-1';
const POLICY = { from: 'allowed', to: 'local_only' };

describe('[contracts:agent-moves] the structure moves by the MCP agent', () => {
  it('[contracts:agent-moves] the agent inputs of the core: an absent neighbor is null and there is no aiPolicyChange', () => {
    expect(AgentReorderSpaceInput.parse({})).toEqual({ beforeSpaceId: null, afterSpaceId: null });
    expect(AgentReorderSpaceInput.parse({ beforeSpaceId: OTHER })).toEqual({ beforeSpaceId: OTHER, afterSpaceId: null });
    expect(AgentMoveFolderInput.parse({ spaceId: SPACE, parentFolderId: null })).toEqual({ spaceId: SPACE, parentFolderId: null, beforeFolderId: null, afterFolderId: null });
    expect(AgentMoveFolderInput.parse({ spaceId: SPACE, parentFolderId: FOLDER, afterFolderId: OTHER, aiPolicyChange: POLICY })).toEqual({
      spaceId: SPACE,
      parentFolderId: FOLDER,
      beforeFolderId: null,
      afterFolderId: OTHER,
    });
    expect(AgentMoveFolderInput.safeParse({ spaceId: SPACE }).success).toBe(false);
    expect(AgentMoveListInput.parse({ spaceId: SPACE, folderId: null, beforeListId: null })).toEqual({ spaceId: SPACE, folderId: null, beforeListId: null, afterListId: null });
    expect(AgentMoveListInput.safeParse({ spaceId: SPACE, folderId: null, beforeListId: 'x' }).success).toBe(false);
    expect(AgentMoveDocInput.parse({ location: { kind: 'list', id: LIST } })).toEqual({ location: { kind: 'list', id: LIST }, beforeDocId: null, afterDocId: null });
    expect(AgentMoveDocInput.safeParse({ location: { kind: 'doc', id: LIST } }).success).toBe(false);
  });

  it('[contracts:agent-moves] the four tools close MCP_TOOL_NAMES in order, with optional neighbors, the doc by id or ref, and answer changed with the write outcome', () => {
    const moves = MCP_TOOL_NAMES.indexOf('move_folder');
    expect(MCP_TOOL_NAMES.slice(moves, moves + 4)).toEqual(['move_folder', 'move_list', 'move_doc', 'reorder_space']);
    expect(MCP_TOOL_NAMES.indexOf('reorder_space')).toBe(51);
    const folder = { id: FOLDER, spaceId: SPACE, parentFolderId: null, idempotencyKey: KEY };
    expect(MoveFolderToolInput.parse(folder)).toEqual(folder);
    expect(MoveFolderToolInput.parse({ ...folder, beforeFolderId: null, afterFolderId: OTHER })).toEqual({ ...folder, beforeFolderId: null, afterFolderId: OTHER });
    expect(MoveFolderToolInput.parse({ ...folder, aiPolicyChange: POLICY })).not.toHaveProperty('aiPolicyChange');
    expect(MoveFolderToolInput.safeParse({ ...folder, idempotencyKey: undefined }).success).toBe(false);
    const list = { id: LIST, spaceId: SPACE, folderId: FOLDER, beforeListId: OTHER, idempotencyKey: KEY };
    expect(MoveListToolInput.parse(list)).toEqual(list);
    expect(MoveListToolInput.safeParse({ ...list, folderId: undefined }).success).toBe(false);
    for (const doc of [DOC, 'DOC-12']) {
      const input = { doc, location: { kind: 'folder', id: FOLDER }, idempotencyKey: KEY };
      expect(MoveDocToolInput.parse(input)).toEqual(input);
    }
    expect(MoveDocToolInput.safeParse({ doc: '', location: { kind: 'folder', id: FOLDER }, idempotencyKey: KEY }).success).toBe(false);
    const space = { id: SPACE, afterSpaceId: OTHER, idempotencyKey: KEY };
    expect(ReorderSpaceToolInput.parse(space)).toEqual(space);

    const outcome = { changed: false, replayed: true, trace_id: TRACE_ID };
    expect(MoveFolderToolOutput.parse({ id: FOLDER, spaceId: SPACE, parentFolderId: null, ...outcome })).toEqual({ id: FOLDER, spaceId: SPACE, parentFolderId: null, ...outcome });
    expect(MoveListToolOutput.parse({ id: LIST, spaceId: SPACE, folderId: null, ...outcome }).changed).toBe(false);
    expect(MoveDocToolOutput.parse({ id: DOC, ref: 'DOC-12', location: { kind: 'list', id: LIST }, ...outcome }).ref).toBe('DOC-12');
    expect(ReorderSpaceToolOutput.parse({ id: SPACE, ...outcome }).replayed).toBe(true);
    expect(ReorderSpaceToolOutput.safeParse({ id: SPACE, replayed: true, trace_id: TRACE_ID }).success).toBe(false);
  });

  it('[contracts:agent-moves] list_docs takes the order, recent by default', () => {
    expect(ListDocsToolInput.parse({}).order).toBe('recent');
    expect(ListDocsToolInput.parse({ order: 'manual', location: { kind: 'list', id: LIST } }).order).toBe('manual');
    expect(ListDocsToolInput.safeParse({ order: 'title' }).success).toBe(false);
  });

  it('[contracts:agent-moves] the four moves close SESSION_WRITE_OPERATIONS, and a write carries the place before and after as paths of names', () => {
    expect(SESSION_WRITE_OPERATIONS.slice(-4)).toEqual(['move_folder', 'move_list', 'move_doc', 'reorder_space']);
    expect(SESSION_WRITE_OPERATIONS).toHaveLength(36);
    const target = { kind: 'folder', id: FOLDER, ref: null, name: 'Folder', spaceId: SPACE, folderId: null, listId: null };
    const write = { id: OTHER, operation: 'move_folder', createdAt: '2026-11-30T12:00:00.000Z', target, changes: [], move: { from: ['Space A'], to: ['Space B', 'Parent'] } };
    expect(SessionWrite.parse(write)).toEqual(write);
    const reorder = { ...write, operation: 'reorder_space', target: { ...target, kind: 'space' }, move: { from: null, to: null } };
    expect(SessionWrite.parse(reorder)).toEqual(reorder);
    expect(SessionWrite.safeParse({ ...write, move: undefined }).success).toBe(false);
    expect(SessionWrite.safeParse({ ...write, move: { from: 'Space A', to: null } }).success).toBe(false);
  });

  it('[contracts:agent-moves] UndoMove pairs effect and reason, carries its own detail outside UndoDetail, and the three new reasons close UNDO_REASONS', () => {
    const moveReasons = UNDO_REASONS.indexOf('place_gone');
    expect(UNDO_REASONS.slice(moveReasons, moveReasons + 3)).toEqual(['place_gone', 'policy_changed', 'too_deep']);
    expect(UNDO_REASONS.indexOf('too_deep')).toBe(UNDO_REASONS.indexOf('deleted_after_session') + 3);
    const detail = { kind: 'move', from: ['Space A', 'Folder'], to: ['Space B'] };
    const move = { kind: 'folder', id: FOLDER, ref: null, name: 'Folder', effect: 'restore', reason: 'changed_by_session', detail };
    expect(UndoMove.parse(move)).toEqual(move);
    expect(UndoMove.parse({ ...move, effect: 'preserve', reason: 'changed_after_session' }).effect).toBe('preserve');
    for (const reason of ['would_cycle', 'too_deep', 'policy_changed', 'place_gone']) expect(UndoMove.parse({ ...move, effect: 'conflict', reason }).reason).toBe(reason);
    expect(UndoMove.safeParse({ ...move, reason: 'changed_after_session' }).success).toBe(false);
    expect(UndoMove.safeParse({ ...move, effect: 'preserve', reason: 'changed_by_session' }).success).toBe(false);
    expect(UndoMove.safeParse({ ...move, effect: 'conflict', reason: 'changed_by_session' }).success).toBe(false);
    expect(UndoMove.safeParse({ ...move, effect: 'archive', reason: 'created_by_session' }).success).toBe(false);
    expect(UndoMove.parse({ ...move, kind: 'space', id: SPACE, detail: { kind: 'move', from: null, to: null } }).detail.from).toBeNull();
    expect(UndoMove.parse({ ...move, kind: 'doc', id: DOC, ref: 'DOC-4' }).ref).toBe('DOC-4');
    expect(UndoMove.safeParse({ ...move, kind: 'task' }).success).toBe(false);
    expect(UndoDetail.safeParse(detail).success).toBe(false);
    const preview = { sessionId: SPACE, items: [], comments: [], docs: [], containers: [], renames: [], moves: [move], alreadyUndone: 0 };
    expect(UndoAgentSessionPreview.parse(preview)).toEqual(preview);
    expect(UndoAgentSessionPreview.safeParse({ ...preview, moves: undefined }).success).toBe(false);
  });
});
