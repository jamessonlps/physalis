import { describe, expect, it } from 'vitest';
import {
  AppendToDocToolInput,
  AppendToDocToolOutput,
  CreateDocToolInput,
  CreateDocToolOutput,
  MCP_DOC_RESOURCE_PREFIX,
  MCP_TOOL_NAMES,
  SESSION_WRITE_TARGET_KINDS,
  SessionWrite,
  SessionWriteTarget,
  UNDO_REASONS,
  UndoAgentSessionPreview,
  UndoAgentSessionResponse,
  UndoDoc,
} from './index.ts';

const ID = '019a0000-0000-7000-8000-000000001100';
const SESSION = '019a0000-0000-7000-8000-000000002010';
const TRACE_ID = 'a'.repeat(32);

const UNDO_DOC = { docId: ID, ref: 'DOC-4', title: 'Meeting notes', effect: 'archive', reason: 'created_by_session' };
const PREVIEW = { sessionId: SESSION, items: [], comments: [], docs: [UNDO_DOC], containers: [], renames: [], moves: [], alreadyUndone: 1 };

describe('[contracts:collaboration-mcp] doc tools, doc undo and doc target', () => {
  it('[contracts:collaboration-mcp] create_doc and append_to_doc come after add_comment, and get_context comes right after', () => {
    expect(MCP_TOOL_NAMES.slice(8, 12)).toEqual(['add_comment', 'create_doc', 'append_to_doc', 'get_context']);
    expect(MCP_DOC_RESOURCE_PREFIX).toBe('app://doc/');
  });

  it('[contracts:collaboration-mcp] create_doc carries the creation request plus the key; the content is empty if absent', () => {
    const input = { title: '  Plan  ', location: { kind: 'space', id: ID }, idempotencyKey: 'key-1' };
    expect(CreateDocToolInput.parse(input)).toEqual({ title: 'Plan', location: { kind: 'space', id: ID }, contentMd: '', idempotencyKey: 'key-1' });
    expect(CreateDocToolInput.safeParse({ ...input, idempotencyKey: undefined }).success).toBe(false);
    expect(CreateDocToolInput.safeParse({ ...input, location: { kind: 'task', id: ID } }).success).toBe(false);
    expect(CreateDocToolInput.safeParse({ ...input, title: '   ' }).success).toBe(false);
  });

  it('[contracts:collaboration-mcp] append_to_doc carries the doc (id or ref), the non-empty text and the key', () => {
    const input = { doc: 'DOC-4', contentMd: 'More: one paragraph.', idempotencyKey: 'key-2' };
    expect(AppendToDocToolInput.parse(input)).toEqual(input);
    expect(AppendToDocToolInput.safeParse({ ...input, doc: '' }).success).toBe(false);
    expect(AppendToDocToolInput.safeParse({ ...input, contentMd: '   ' }).success).toBe(false);
    expect(AppendToDocToolInput.safeParse({ ...input, idempotencyKey: undefined }).success).toBe(false);
  });

  it('[contracts:collaboration-mcp] the outputs of both tools carry replayed and trace_id', () => {
    const created = { id: ID, ref: 'DOC-4', revision: 1, replayed: false, trace_id: TRACE_ID };
    expect(CreateDocToolOutput.parse(created)).toEqual(created);
    expect(CreateDocToolOutput.safeParse({ id: ID, ref: 'DOC-4', revision: 1 }).success).toBe(false);
    const queued = { id: ID, ref: 'DOC-4', operationId: ID, status: 'queued', replayed: true, trace_id: TRACE_ID };
    expect(AppendToDocToolOutput.parse(queued)).toEqual(queued);
    expect(AppendToDocToolOutput.safeParse({ ...queued, status: 'applied' }).success).toBe(false);
    expect(AppendToDocToolOutput.safeParse({ ...queued, trace_id: undefined }).success).toBe(false);
  });

  it('[contracts:collaboration-mcp] UndoDoc has the two effects and the two doc reasons, and doc_text_kept is a new reason', () => {
    expect(UNDO_REASONS).toContain('doc_text_kept');
    expect(UndoDoc.parse(UNDO_DOC)).toEqual(UNDO_DOC);
    const kept = { ...UNDO_DOC, effect: 'preserve', reason: 'doc_text_kept' };
    expect(UndoDoc.parse(kept)).toEqual(kept);
    expect(UndoDoc.safeParse({ ...UNDO_DOC, ref: 'TASK-4' }).success).toBe(false);
    expect(UndoDoc.safeParse({ ...UNDO_DOC, effect: 'purge' }).success).toBe(false);
    expect(UndoDoc.safeParse({ ...UNDO_DOC, reason: 'container_not_empty' }).success).toBe(false);
  });

  it('[contracts:collaboration-mcp] the preview and the response require the docs, and alreadyUndone is still an integer', () => {
    expect(UndoAgentSessionPreview.parse(PREVIEW)).toEqual(PREVIEW);
    expect(UndoAgentSessionResponse.parse(PREVIEW)).toEqual(PREVIEW);
    const withoutDocs = { sessionId: SESSION, items: [], comments: [], containers: [], renames: [], moves: [], alreadyUndone: 1 };
    expect(UndoAgentSessionPreview.safeParse(withoutDocs).success).toBe(false);
    expect(UndoAgentSessionResponse.safeParse(withoutDocs).success).toBe(false);
    expect(UndoAgentSessionPreview.safeParse({ ...PREVIEW, alreadyUndone: 1.5 }).success).toBe(false);
  });

  it('[contracts:collaboration-mcp] the doc target carries the ref DOC-n; task keeps TASK-n and container has null', () => {
    expect(SESSION_WRITE_TARGET_KINDS).toContain('doc');
    const target = { kind: 'doc', id: ID, ref: 'DOC-4', name: 'Notes', spaceId: ID, folderId: null, listId: null };
    expect(SessionWriteTarget.parse(target)).toEqual(target);
    expect(SessionWriteTarget.parse({ ...target, kind: 'task', ref: 'TASK-2' }).ref).toBe('TASK-2');
    expect(SessionWriteTarget.parse({ ...target, kind: 'space', ref: null }).ref).toBeNull();
    expect(SessionWriteTarget.safeParse({ ...target, ref: 'NOTE-4' }).success).toBe(false);
    const write = { id: ID, operation: 'create_doc', createdAt: '2026-11-07T12:00:00.000Z', target, changes: [], move: null };
    expect(SessionWrite.parse(write)).toEqual(write);
    expect(SessionWrite.parse({ ...write, operation: 'append_to_doc' }).operation).toBe('append_to_doc');
  });
});
