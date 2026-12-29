import { describe, expect, it } from 'vitest';
import { DOC_VERSION_PAGE_SIZE, DocUndoPayload, ListDocVersionsInput, UNDO_REASONS, UndoDoc, UndoDocTextDetail } from './index.ts';

const DOC = '019a0000-0000-7000-8000-000000003010';
const SESSION = '019a0000-0000-7000-8000-000000003020';
const row = { docId: DOC, ref: 'DOC-4', title: 'Script', effect: 'restore', reason: 'doc_text_by_session' } as const;

describe('[contracts:undo-text-reasons] the session undo of the text of a doc', () => {
  it('[contracts:undo-text-reasons] the two text reasons close UNDO_REASONS, in order', () => {
    expect(UNDO_REASONS.slice(-2)).toEqual(['doc_text_by_session', 'doc_text_changed_after']);
    expect(UNDO_REASONS).toContain('doc_text_kept');
  });

  it('[contracts:undo-text-reasons] the two text reasons close the reasons of UndoDoc', () => {
    expect(UndoDoc.shape.reason.options.slice(-2)).toEqual(['doc_text_by_session', 'doc_text_changed_after']);
    expect(UndoDoc.shape.reason.options).toContain('doc_text_kept');
  });

  it('[contracts:undo-text-reasons] a text row carries the doc_text detail with the number of passages', () => {
    const restore = { ...row, detail: { kind: 'doc_text', hunks: 1 } };
    expect(UndoDoc.parse(restore)).toEqual(restore);
    const preserve = { ...row, effect: 'preserve', reason: 'doc_text_changed_after', detail: { kind: 'doc_text', hunks: 3 } };
    expect(UndoDoc.parse(preserve)).toEqual(preserve);
  });

  it('[contracts:undo-text-reasons] the doc_text detail refuses zero passages', () => {
    expect(UndoDocTextDetail.safeParse({ kind: 'doc_text', hunks: 0 }).success).toBe(false);
    expect(UndoDoc.safeParse({ ...row, detail: { kind: 'doc_text', hunks: 0 } }).success).toBe(false);
  });

  it('[contracts:undo-text-reasons] the detail refuses an unknown kind', () => {
    expect(UndoDoc.safeParse({ ...row, detail: { kind: 'doc_blocks', hunks: 2 } }).success).toBe(false);
    expect(UndoDoc.safeParse({ ...row, detail: { kind: 'move', from: null, to: null } }).success).toBe(false);
  });

  it('[contracts:undo-text-reasons] a row without detail and an attachment row stay valid', () => {
    const kept = { ...row, effect: 'preserve', reason: 'doc_text_kept' };
    expect(UndoDoc.parse(kept)).toEqual(kept);
    const attachment = { ...row, reason: 'attachment_added_by_session', detail: { kind: 'attachment', name: 'plan.pdf' } };
    expect(UndoDoc.parse(attachment)).toEqual(attachment);
  });

  it('[contracts:undo-text-reasons] the session form of the undo payload is strict', () => {
    expect(DocUndoPayload.parse({ sessionId: SESSION })).toEqual({ sessionId: SESSION });
    expect(DocUndoPayload.safeParse({}).success).toBe(false);
    expect(DocUndoPayload.safeParse({ sessionId: 'session' }).success).toBe(false);
    expect(DocUndoPayload.safeParse({ sessionId: SESSION, contentMd: 'Text.' }).success).toBe(false);
  });

  it('[contracts:undo-text-reasons] the history page takes a limit from 1 to 50, 50 by default', () => {
    expect(ListDocVersionsInput.parse({}).limit).toBe(DOC_VERSION_PAGE_SIZE);
    expect(ListDocVersionsInput.parse({ limit: 1 }).limit).toBe(1);
    expect(ListDocVersionsInput.parse({ limit: 50 }).limit).toBe(50);
    expect(ListDocVersionsInput.safeParse({ limit: 0 }).success).toBe(false);
    expect(ListDocVersionsInput.safeParse({ limit: 51 }).success).toBe(false);
  });
});
