import { describe, expect, it } from 'vitest';
import {
  CHAT_EDIT_ALREADY_UNDONE,
  CHAT_EDIT_NOT_APPLIED,
  CHAT_EDITS_PER_ANSWER_MAX,
  ChatDocEdit,
  ChatMessageOutput,
  ChatPart,
  ChatUndoDocEditResponse,
  DocOperationUndoPayload,
  DocSessionUndoPayload,
  DocUndoPayload,
} from './index.ts';

const EDIT = '019a0000-0000-7000-8000-000000006001';
const DOC = '019a0000-0000-7000-8000-000000006002';
const MESSAGE = '019a0000-0000-7000-8000-000000006003';
const SESSION = '019a0000-0000-7000-8000-000000006004';
const OPERATION = '019a0000-0000-7000-8000-000000006005';

const CARD = {
  editId: EDIT,
  docId: DOC,
  ref: 'DOC-3',
  title: 'Q4 plan',
  docState: 'active',
  edit: { status: 'applied' },
  undo: null,
} as const;

const message = { id: MESSAGE, role: 'assistant', status: 'done', markdown: 'I edited it.', createdAt: '2026-11-30T12:00:00.000Z', feedback: null };

describe('[contracts:revert-by-operation] the card of the Brain doc edit and the undo by operation', () => {
  it('[contracts:revert-by-operation] the card with the edit still in the queue', () => {
    const card = { ...CARD, edit: { status: 'pending' } };
    expect(ChatDocEdit.parse(card)).toEqual(card);
  });

  it('[contracts:revert-by-operation] the card with the edit applied and no undo', () => {
    expect(ChatDocEdit.parse(CARD)).toEqual(CARD);
  });

  it('[contracts:revert-by-operation] the card with the edit that failed carries the code', () => {
    const card = { ...CARD, edit: { status: 'failed', code: 'text_not_found' } };
    expect(ChatDocEdit.parse(card)).toEqual(card);
  });

  it('[contracts:revert-by-operation] the card undone carries the numbers of the preview', () => {
    const card = { ...CARD, undo: { status: 'applied', restored: 2, kept: 1 } };
    expect(ChatDocEdit.parse(card)).toEqual(card);
  });

  it('[contracts:revert-by-operation] the card with the undo still in the queue', () => {
    const card = { ...CARD, undo: { status: 'pending', restored: 1, kept: 0 } };
    expect(ChatDocEdit.parse(card)).toEqual(card);
  });

  it('[contracts:revert-by-operation] the card with the undo that failed in the collab carries the code and the numbers', () => {
    const card = { ...CARD, undo: { status: 'failed', code: 'doc_not_found', restored: 1, kept: 0 } };
    expect(ChatDocEdit.parse(card)).toEqual(card);
  });

  it('[contracts:revert-by-operation] a failed edit without the code is refused', () => {
    expect(ChatDocEdit.safeParse({ ...CARD, edit: { status: 'failed' } }).success).toBe(false);
    expect(ChatDocEdit.safeParse({ ...CARD, undo: { status: 'failed', restored: 1, kept: 0 } }).success).toBe(false);
  });

  it('[contracts:revert-by-operation] an undo that restores zero passages is refused', () => {
    expect(ChatDocEdit.safeParse({ ...CARD, undo: { status: 'applied', restored: 0, kept: 2 } }).success).toBe(false);
    expect(ChatDocEdit.safeParse({ ...CARD, undo: { status: 'applied', restored: 1, kept: -1 } }).success).toBe(false);
  });

  it('[contracts:revert-by-operation] the doc_edit part is the last one of ChatPart', () => {
    const last = ChatPart.options.at(-1);
    expect(last?.safeParse({ type: 'doc_edit', ...CARD }).success).toBe(true);
    expect(ChatPart.parse({ type: 'doc_edit', ...CARD })).toEqual({ type: 'doc_edit', ...CARD });
  });

  it('[contracts:revert-by-operation] the message takes up to 10 doc edits', () => {
    const ten = Array.from({ length: CHAT_EDITS_PER_ANSWER_MAX }, () => CARD);
    expect(ChatMessageOutput.parse({ ...message, docEdits: ten }).docEdits).toHaveLength(10);
  });

  it('[contracts:revert-by-operation] the message refuses 11 doc edits', () => {
    const eleven = Array.from({ length: CHAT_EDITS_PER_ANSWER_MAX + 1 }, () => CARD);
    expect(ChatMessageOutput.safeParse({ ...message, docEdits: eleven }).success).toBe(false);
  });

  it('[contracts:revert-by-operation] the undo payload takes the session', () => {
    expect(DocUndoPayload.parse({ sessionId: SESSION })).toEqual({ sessionId: SESSION });
    expect(DocSessionUndoPayload.safeParse({ sessionId: SESSION }).success).toBe(true);
  });

  it('[contracts:revert-by-operation] the undo payload takes the operation', () => {
    expect(DocUndoPayload.parse({ operationId: OPERATION })).toEqual({ operationId: OPERATION });
    expect(DocOperationUndoPayload.safeParse({ operationId: OPERATION }).success).toBe(true);
  });

  it('[contracts:revert-by-operation] the undo payload refuses the session and the operation together', () => {
    expect(DocUndoPayload.safeParse({ sessionId: SESSION, operationId: OPERATION }).success).toBe(false);
  });

  it('[contracts:revert-by-operation] the undo payload refuses an empty object', () => {
    expect(DocUndoPayload.safeParse({}).success).toBe(false);
  });

  it('[contracts:revert-by-operation] the undo payload refuses an extra field', () => {
    expect(DocUndoPayload.safeParse({ operationId: OPERATION, contentMd: 'Text.' }).success).toBe(false);
    expect(DocUndoPayload.safeParse({ operationId: 'operation' }).success).toBe(false);
  });

  it('[contracts:revert-by-operation] the undo response is the card, and the two new codes', () => {
    const edit = { ...CARD, undo: { status: 'pending', restored: 1, kept: 1 } };
    expect(ChatUndoDocEditResponse.parse({ edit })).toEqual({ edit });
    expect(ChatUndoDocEditResponse.safeParse({ edit, replayed: true }).success).toBe(false);
    expect([CHAT_EDIT_NOT_APPLIED, CHAT_EDIT_ALREADY_UNDONE]).toEqual(['edit_not_applied', 'edit_already_undone']);
  });
});
