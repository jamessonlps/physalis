import { describe, expect, it } from 'vitest';
import {
  AgentDocLifecycleResponse,
  ArchiveDocToolInput,
  ArchiveDocToolOutput,
  CHAT_DOC_ACTIONS,
  CHAT_DOC_CARD_STATES,
  CHAT_LIST_DOCS_MAX,
  ChatDocAction,
  ChatDocLifecycleInput,
  ChatListDocsInput,
  ChatMessageOutput,
  ChatPart,
  ChatUndoDocActionResponse,
  DeleteDocToolInput,
  DeleteDocToolOutput,
  DOC_LIST_STATES,
  DocInState,
  ListDocsToolInput,
  ListDocsToolOutput,
  MCP_TOOL_NAMES,
  RestoreDocFromTrashToolInput,
  RestoreDocFromTrashToolOutput,
  RestoreDocToolInput,
  RestoreDocToolOutput,
  SESSION_WRITE_OPERATIONS,
  UndoDoc,
} from './index.ts';

const ID = '019a0000-0000-7000-8000-000000002200';
const OTHER = '019a0000-0000-7000-8000-000000002201';
const TRACE_ID = 'b'.repeat(32);
const AT = '2026-11-27T12:00:00.000Z';

describe('[contracts:agent-doc-lifecycle] the doc lifecycle by the MCP agent and by the Brain', () => {
  it('[contracts:agent-doc-lifecycle] the four tools close MCP_TOOL_NAMES in order, take the ref and the key, and answer the ref, the new state and the trace_id; there is no tool to delete for good', () => {
    const lifecycle = MCP_TOOL_NAMES.indexOf('archive_doc');
    expect(MCP_TOOL_NAMES.slice(lifecycle, lifecycle + 8)).toEqual([
      'archive_doc',
      'delete_doc',
      'restore_doc',
      'restore_doc_from_trash',
      'move_folder',
      'move_list',
      'move_doc',
      'reorder_space',
    ]);
    expect(MCP_TOOL_NAMES.some((name) => name.startsWith('purge'))).toBe(false);
    const input = { ref: 'DOC-12', idempotencyKey: 'key-1' };
    for (const schema of [ArchiveDocToolInput, DeleteDocToolInput, RestoreDocToolInput, RestoreDocFromTrashToolInput]) {
      expect(schema.parse(input)).toEqual(input);
      expect(schema.safeParse({ ...input, ref: 'TASK-12' }).success).toBe(false);
      expect(schema.safeParse({ ref: 'DOC-12' }).success).toBe(false);
    }
    const output = { id: ID, ref: 'DOC-12', revision: 3, state: 'archived', replayed: false, trace_id: TRACE_ID };
    for (const schema of [ArchiveDocToolOutput, DeleteDocToolOutput, RestoreDocToolOutput, RestoreDocFromTrashToolOutput]) {
      expect(schema.parse(output)).toEqual(output);
      expect(schema.safeParse({ ...output, trace_id: undefined }).success).toBe(false);
      expect(schema.safeParse({ ...output, state: 'gone' }).success).toBe(false);
    }
    expect(AgentDocLifecycleResponse.parse({ id: ID, ref: 'DOC-12', revision: 2, state: 'trash' }).state).toBe('trash');
    expect(AgentDocLifecycleResponse.safeParse({ id: ID, ref: 'DOC-12', revision: 1, state: 'trash' }).success).toBe(false);
  });

  it('[contracts:agent-doc-lifecycle] list_docs takes the state (active by default) and the item carries archivedAt in the archive and deletedAt and daysLeft in the trash', () => {
    expect(DOC_LIST_STATES).toEqual(['active', 'archived', 'trash']);
    expect(ListDocsToolInput.parse({}).state).toBe('active');
    expect(ListDocsToolInput.parse({ state: 'trash' }).state).toBe('trash');
    expect(ListDocsToolInput.safeParse({ state: 'deleted' }).success).toBe(false);
    const base = { id: ID, ref: 'DOC-7', title: 'Plan', location: { kind: 'list', id: OTHER }, updatedAt: AT, resource: 'app://doc/DOC-7' };
    const archived = { ...base, archivedAt: AT };
    const trashed = { ...base, deletedAt: AT, daysLeft: 30 };
    expect(ListDocsToolOutput.parse({ items: [archived, trashed], nextCursor: null, trace_id: TRACE_ID }).items).toEqual([archived, trashed]);
    expect(ListDocsToolOutput.safeParse({ items: [{ ...trashed, daysLeft: 31 }], nextCursor: null, trace_id: TRACE_ID }).success).toBe(false);
    const summary = { id: ID, ref: 'DOC-7', title: 'Plan', location: { kind: 'list', id: OTHER }, excerpt: '', wordCount: 0, revision: 3, updatedAt: AT, updatedByActorId: null, agentEditors: [] };
    expect(DocInState.parse({ ...summary, archivedAt: null, deletedAt: AT, daysLeft: 0 }).daysLeft).toBe(0);
    expect(DocInState.safeParse({ ...summary, archivedAt: null, deletedAt: null }).success).toBe(false);
  });

  it('[contracts:agent-doc-lifecycle] the four activity operations close SESSION_WRITE_OPERATIONS', () => {
    expect(SESSION_WRITE_OPERATIONS.slice(-8, -4)).toEqual(['archive_doc', 'delete_doc', 'restore_doc', 'restore_doc_from_trash']);
    expect(SESSION_WRITE_OPERATIONS.slice(-4)).toEqual(['move_folder', 'move_list', 'move_doc', 'reorder_space']);
  });

  it('[contracts:agent-doc-lifecycle] the doc_action part of the answer and the undo response; the Brain tools take the ref and the list by state', () => {
    expect(CHAT_DOC_ACTIONS).toEqual(['archive', 'delete', 'restore', 'restore_from_trash']);
    expect(CHAT_DOC_CARD_STATES).toEqual(['active', 'archived', 'trash', 'gone']);
    const action = { actionId: ID, docId: OTHER, ref: 'DOC-3', title: 'Minutes', action: 'archive', state: 'applied', docState: 'archived' } as const;
    expect(ChatDocAction.parse(action)).toEqual(action);
    expect(ChatPart.parse({ type: 'doc_action', ...action })).toEqual({ type: 'doc_action', ...action });
    expect(ChatDocAction.safeParse({ ...action, action: 'purge' }).success).toBe(false);
    expect(ChatDocAction.safeParse({ ...action, ref: 'TASK-3' }).success).toBe(false);
    expect(ChatDocAction.safeParse({ ...action, extra: true }).success).toBe(false);
    expect(ChatUndoDocActionResponse.parse({ action: { ...action, state: 'undone', docState: 'active' } }).action.state).toBe('undone');
    const message = { id: ID, role: 'assistant', status: 'done', markdown: 'Done.', createdAt: AT, feedback: null, docActions: [action] };
    expect(ChatMessageOutput.parse(message).docActions).toEqual([action]);
    expect(ChatMessageOutput.safeParse({ ...message, docActions: Array.from({ length: 11 }, () => action) }).success).toBe(false);
    expect(ChatDocLifecycleInput.parse({ ref: 'DOC-3' })).toEqual({ ref: 'DOC-3' });
    expect(ChatDocLifecycleInput.safeParse({ ref: 'DOC-3', expectedRevision: 2 }).success).toBe(false);
    expect(ChatListDocsInput.parse({})).toEqual({ state: 'active', limit: 20, order: 'recent' });
    expect(ChatListDocsInput.parse({ state: 'archived', query: ' minutes ', limit: CHAT_LIST_DOCS_MAX })).toEqual({ state: 'archived', query: 'minutes', limit: 50, order: 'recent' });
    expect(ChatListDocsInput.safeParse({ limit: CHAT_LIST_DOCS_MAX + 1 }).success).toBe(false);
  });

  it('[contracts:agent-doc-lifecycle] the session undo of a doc: the lifecycle reasons, sending back to the trash and the doc deleted for good with no id', () => {
    const doc = { docId: ID, ref: 'DOC-5', title: 'Minutes', effect: 'restore', reason: 'deleted_by_session' } as const;
    expect(UndoDoc.parse(doc)).toEqual(doc);
    expect(UndoDoc.parse({ ...doc, effect: 'delete', reason: 'restored_by_session' }).effect).toBe('delete');
    expect(UndoDoc.parse({ ...doc, effect: 'preserve', reason: 'deleted_after_session' }).reason).toBe('deleted_after_session');
    expect(UndoDoc.parse({ ...doc, docId: null, title: 'DOC-5', effect: 'preserve', reason: 'doc_gone' }).docId).toBeNull();
    expect(UndoDoc.safeParse({ ...doc, reason: 'renamed_by_session' }).success).toBe(false);
  });
});
