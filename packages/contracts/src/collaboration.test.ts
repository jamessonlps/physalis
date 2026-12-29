import { describe, expect, it } from 'vitest';
import {
  AGENT_EDITING_WINDOW_SECONDS,
  AppendToDocInput,
  AppendToDocResponse,
  COLLAB_REJECTIONS,
  CollabRejection,
  COLLAB_UNAVAILABLE_REASON,
  collabDocumentName,
  DOC_EDITOR_SCHEMA_VERSION,
  DOC_MAX_BYTES,
  DOC_OPERATION_ERRORS,
  DOC_OPERATIONS,
  DOC_OPS_QUEUE,
  DOC_STATE_MAX_BYTES,
  DocAgentEditor,
  DocId,
  DocOperationError,
  DocOpsPayload,
  DocOutput,
  DocSummary,
  JOB_PAYLOAD_VERSION,
  JobPayloadBase,
  parseCollabDocumentName,
  SESSION_COOKIE_NAME,
  WorkspaceId,
} from './index.ts';

const WORKSPACE = '019a0000-0000-7000-8000-000000000001';
const DOC = '019a0000-0000-7000-8000-000000009001';
const OPERATION = '019a0000-0000-7000-8000-00000000a001';
const AGENT = '019a0000-0000-7000-8000-0000000000a2';
const SPACE = '019a0000-0000-7000-8000-000000001001';

const SUMMARY = {
  id: DOC,
  ref: 'DOC-1',
  title: 'Notes',
  location: { kind: 'space', id: SPACE },
  excerpt: '',
  wordCount: 0,
  revision: 1,
  updatedAt: '2026-11-15T12:00:00.000Z',
  updatedByActorId: null,
};

describe('[contracts:collaboration] collaboration server and append contracts', () => {
  it('[contracts:collaboration] the constants: cookie, schema version, limits, notice window, refusals, errors and the new operation', () => {
    expect(SESSION_COOKIE_NAME).toBe('physalis_session');
    expect(DOC_EDITOR_SCHEMA_VERSION).toBe(2);
    expect(DOC_STATE_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(DOC_MAX_BYTES).toBe(1024 * 1024);
    expect(AGENT_EDITING_WINDOW_SECONDS).toBe(120);
    expect([...COLLAB_REJECTIONS]).toEqual(['forbidden', 'schema_outdated', 'schema_unsupported', 'too_big']);
    expect(CollabRejection.safeParse('too_big').success).toBe(true);
    expect(CollabRejection.safeParse('permission-denied').success).toBe(false);
    expect([...DOC_OPERATION_ERRORS]).toEqual(['too_big', 'doc_not_found', 'invalid_content', 'text_not_found', 'ambiguous_match', 'apply_failed', 'changed_after']);
    expect(DocOperationError.safeParse('retry').success).toBe(false);
    expect(DOC_OPERATIONS).toContain('append_to_doc');
  });

  it('[contracts:docs-schema-v2] the editor schema version is 2 (the id on every block)', () => {
    expect(DOC_EDITOR_SCHEMA_VERSION).toBe(2);
  });

  it('[contracts:docs-schema-v2] the transient load failure has its own reason, outside the real refusals', () => {
    expect(COLLAB_UNAVAILABLE_REASON).toBe('unavailable');
    expect(CollabRejection.safeParse(COLLAB_UNAVAILABLE_REASON).success).toBe(false);
  });

  it('[contracts:collaboration] the document name is <workspaceId>:<docId>, and the inverse refuses the rest', () => {
    const name = collabDocumentName(WorkspaceId.parse(WORKSPACE), DocId.parse(DOC));
    expect(name).toBe(`${WORKSPACE}:${DOC}`);
    expect(parseCollabDocumentName(name)).toEqual({ workspaceId: WORKSPACE, docId: DOC });
    for (const other of ['', DOC, `${WORKSPACE}:`, `:${DOC}`, `${WORKSPACE}:${DOC}:x`, `${WORKSPACE}:DOC-1`, `x:${DOC}`, `${WORKSPACE.toUpperCase()}x:${DOC}`]) {
      expect(parseCollabDocumentName(other)).toBeNull();
    }
  });

  it('[contracts:collaboration] agentEditors is required in the summary and in the open doc, with the actor and the since', () => {
    const editor = { actorId: AGENT, since: '2026-11-15T11:59:00.000Z' };
    expect(DocAgentEditor.parse(editor)).toEqual(editor);
    expect(DocAgentEditor.safeParse({ actorId: AGENT, since: 'yesterday' }).success).toBe(false);
    expect(DocSummary.safeParse(SUMMARY).success).toBe(false);
    expect(DocSummary.parse({ ...SUMMARY, agentEditors: [editor] }).agentEditors).toEqual([editor]);
    const opened = { ...SUMMARY, contentMd: '', createdAt: '2026-11-15T11:00:00.000Z', createdByActorId: AGENT };
    expect(DocOutput.safeParse(opened).success).toBe(false);
    expect(DocOutput.parse({ ...opened, agentEditors: [] }).agentEditors).toEqual([]);
  });

  it('[contracts:collaboration] the append accepts non-empty Markdown up to 1 MiB in bytes; empty, only spaces or above the limit does not', () => {
    expect(AppendToDocInput.parse({ contentMd: 'More: one paragraph.' })).toEqual({ contentMd: 'More: one paragraph.' });
    expect(AppendToDocInput.safeParse({}).success).toBe(false);
    for (const [contentMd, code] of [
      ['', 'too_small'],
      ['  \n\t ', 'too_small'],
      ['é'.repeat(DOC_MAX_BYTES / 2 + 1), 'too_big'],
    ] as const) {
      const result = AppendToDocInput.safeParse({ contentMd });
      expect(result.success).toBe(false);
      expect(result.error?.issues.map((issue) => [issue.path.join('.'), issue.code])).toEqual([['contentMd', code]]);
    }
    expect(AppendToDocInput.safeParse({ contentMd: 'a'.repeat(DOC_MAX_BYTES) }).success).toBe(true);
  });

  it('[contracts:collaboration] the append response says the operation was queued', () => {
    const response = { id: DOC, ref: 'DOC-1', operationId: OPERATION, status: 'queued' };
    expect(AppendToDocResponse.parse(response)).toEqual(response);
    expect(AppendToDocResponse.safeParse({ ...response, status: 'applied' }).success).toBe(false);
    expect(AppendToDocResponse.safeParse({ ...response, operationId: 'op-1' }).success).toBe(false);
  });

  it('[contracts:collaboration] the doc-ops queue payload extends the base with the doc and the operation', () => {
    expect(DOC_OPS_QUEUE).toBe('doc-ops');
    const payload = { version: JOB_PAYLOAD_VERSION, workspaceId: WORKSPACE, docItemId: DOC, operationId: OPERATION };
    expect(DocOpsPayload.parse(payload)).toEqual(payload);
    expect(JobPayloadBase.safeParse(payload).success).toBe(true);
    expect(DocOpsPayload.safeParse({ ...payload, operationId: undefined }).success).toBe(false);
    expect(DocOpsPayload.safeParse({ ...payload, docItemId: 'DOC-1' }).success).toBe(false);
    expect(DocOpsPayload.safeParse({ ...payload, version: 2 }).success).toBe(false);
  });
});
