import { describe, expect, it } from 'vitest';
import { DOC_OPERATION_ERRORS, DOC_OPERATION_KINDS, DOC_OPERATIONS, DocOperationKind } from './docs.ts';
import {
  DOC_RESTORE_STATES,
  DOC_VERSION_BASE_MOVED,
  DOC_VERSION_COMPARES,
  DOC_VERSION_EDITOR_WINDOW_MINUTES,
  DOC_VERSION_FULL_RETENTION_DAYS,
  DOC_VERSION_PAGE_SIZE,
  DOC_VERSION_PRUNE_BATCH_SIZE,
  DOC_VERSION_UNCHANGED,
  DOC_VERSION_VIAS,
  DocBlockDigest,
  DocRestoreOutcome,
  DocVersionOutput,
  ListDocVersionsOutput,
  ReadDocVersionInput,
  RESTORE_DOC_VERSION_OPERATION,
  RestoreDocVersionInput,
  RestoreDocVersionPayload,
  RestoreDocVersionResponse,
} from './doc-versions.ts';

const MARK = '[contracts:doc-versions]';
const VERSION = '019a0000-0000-7000-8000-0000000000a1';
const BASE = '019a0000-0000-7000-8000-0000000000a2';
const ACTOR = '019a0000-0000-7000-8000-0000000000a3';
const SESSION = '019a0000-0000-7000-8000-0000000000a4';
const OPERATION = '019a0000-0000-7000-8000-0000000000a5';
const AT = '2026-11-30T12:00:00.000Z';
const HUNK = `c:${'0'.repeat(15)}1`;
const FP = 'abcdef0123456789';

function listItem(origin: unknown) {
  return {
    id: VERSION,
    seq: 3,
    via: 'mcp',
    authors: [{ id: ACTOR, name: 'Agent', kind: 'agent' }],
    createdAt: AT,
    updatedAt: AT,
    summary: { added: 1, removed: 0, changed: 2 },
    origin,
    current: true,
  };
}

describe(`${MARK} the version history contract`, () => {
  it(`${MARK} the vias in order, the limits and the fixed names`, () => {
    expect([...DOC_VERSION_VIAS]).toEqual(['baseline', 'editor', 'mcp', 'brain', 'restore', 'undo']);
    expect(DOC_VERSION_EDITOR_WINDOW_MINUTES).toBe(10);
    expect(DOC_VERSION_FULL_RETENTION_DAYS).toBe(30);
    expect(DOC_VERSION_PAGE_SIZE).toBe(50);
    expect(DOC_VERSION_PRUNE_BATCH_SIZE).toBe(200);
    expect([...DOC_VERSION_COMPARES]).toEqual(['previous', 'current']);
    expect([...DOC_RESTORE_STATES]).toEqual(['pending', 'applied', 'failed']);
    expect(RESTORE_DOC_VERSION_OPERATION).toBe('restore_doc_version');
    expect(DOC_VERSION_BASE_MOVED).toBe('doc_changed');
    expect(DOC_VERSION_UNCHANGED).toBe('unchanged');
  });

  it(`${MARK} the operation kinds come with restore and undo, changed_after and restore_doc_version come last`, () => {
    expect([...DOC_OPERATION_KINDS]).toEqual(['append', 'edit', 'restore', 'undo']);
    expect(DocOperationKind.safeParse('move').success).toBe(false);
    expect(DOC_OPERATION_ERRORS.at(-1)).toBe('changed_after');
    expect(DOC_OPERATIONS.at(-1)).toBe('restore_doc_version');
  });

  it(`${MARK} the list and the version read with each origin`, () => {
    const origins = [
      { kind: 'session', sessionId: SESSION, sessionName: 'Review' },
      { kind: 'brain', conversationId: null, messageId: null },
      { kind: 'brain', conversationId: SESSION, messageId: OPERATION },
      { kind: 'restore', versionId: BASE, seq: 1, createdAt: AT },
      { kind: 'none' },
    ];
    for (const origin of origins) {
      expect(ListDocVersionsOutput.parse({ items: [listItem(origin)], nextCursor: null, current: VERSION }).items[0]?.origin).toEqual(origin);
    }
    expect(ListDocVersionsOutput.safeParse({ items: [listItem({ kind: 'session', sessionId: SESSION })], nextCursor: null, current: null }).success).toBe(false);
    expect(ListDocVersionsOutput.safeParse({ items: [{ ...listItem({ kind: 'none' }), via: 'web' }], nextCursor: null, current: null }).success).toBe(false);
    const read = {
      version: listItem({ kind: 'none' }),
      contentMd: 'Text',
      blocks: [{ id: 'b1', markdown: 'Text' }],
      compare: 'previous',
      comparedWith: null,
      hunks: [{ id: 'p:0123456789abcdef', kind: 'added', before: [], after: [{ id: null, markdown: 'Text' }] }],
    };
    expect(DocVersionOutput.parse(read)).toEqual(read);
    expect(DocVersionOutput.safeParse({ ...read, hunks: [{ ...read.hunks[0], id: 'x:0123456789abcdef' }] }).success).toBe(false);
    expect(ReadDocVersionInput.parse({})).toEqual({ compare: 'previous' });
    expect(ReadDocVersionInput.safeParse({ compare: 'next' }).success).toBe(false);
  });

  it(`${MARK} the restore body: whole, with passages, empty and repeated refused, only the current comparison`, () => {
    expect(RestoreDocVersionInput.parse({ baseVersionId: BASE })).toEqual({ baseVersionId: BASE });
    expect(RestoreDocVersionInput.parse({ baseVersionId: BASE, hunks: [HUNK] })).toEqual({ baseVersionId: BASE, hunks: [HUNK] });
    expect(RestoreDocVersionInput.safeParse({ baseVersionId: BASE, hunks: [] }).success).toBe(false);
    expect(RestoreDocVersionInput.safeParse({ baseVersionId: BASE, hunks: [HUNK, HUNK] }).success).toBe(false);
    expect(RestoreDocVersionInput.safeParse({ baseVersionId: BASE, hunks: ['p:0123456789abcdef'] }).success).toBe(false);
    expect(RestoreDocVersionInput.safeParse({ baseVersionId: BASE, hunks: ['c:xyz'] }).success).toBe(false);
    expect(RestoreDocVersionInput.safeParse({ baseVersionId: 'x' }).success).toBe(false);
    expect(RestoreDocVersionInput.safeParse({ baseVersionId: BASE, extra: 1 }).success).toBe(false);
  });

  it(`${MARK} the operation payload, the response and the outcome`, () => {
    const hunk = { id: HUNK, versionStart: 1, versionCount: 1, baseStart: 1, baseCount: 0, expected: [], anchorBefore: FP, anchorAfter: null };
    const payload = { versionId: VERSION, baseVersionId: BASE, baseContentHash: 'f'.repeat(64), hunks: [hunk] };
    expect(RestoreDocVersionPayload.parse(payload)).toEqual(payload);
    expect(RestoreDocVersionPayload.parse({ ...payload, hunks: null }).hunks).toBeNull();
    expect(RestoreDocVersionPayload.safeParse({ ...payload, hunks: [] }).success).toBe(false);
    expect(RestoreDocVersionPayload.safeParse({ ...payload, hunks: [{ ...hunk, baseCount: 1 }] }).success).toBe(false);
    expect(RestoreDocVersionPayload.safeParse({ ...payload, hunks: [{ ...hunk, versionCount: 0 }] }).success).toBe(false);
    expect(RestoreDocVersionPayload.safeParse({ ...payload, baseContentHash: 'F'.repeat(64) }).success).toBe(false);
    expect(RestoreDocVersionResponse.parse({ kind: 'queued', operationId: OPERATION })).toEqual({ kind: 'queued', operationId: OPERATION });
    expect(DocRestoreOutcome.parse({ state: 'failed', errorCode: 'changed_after', versionId: null, previousVersionId: null }).errorCode).toBe('changed_after');
    expect(DocRestoreOutcome.safeParse({ state: 'done', errorCode: null, versionId: null, previousVersionId: null }).success).toBe(false);
    expect(DocBlockDigest.safeParse({ id: 'b1', fingerprint: FP, markdown: '' }).success).toBe(true);
    expect(DocBlockDigest.safeParse({ id: 'b1', fingerprint: 'ABCDEF0123456789', markdown: '' }).success).toBe(false);
  });
});
