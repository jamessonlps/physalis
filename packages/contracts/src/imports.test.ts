import { describe, expect, it } from 'vitest';
import {
  BeginImportInput,
  BeginImportToolInput,
  CreateDocInput,
  CreateTaskInput,
  DOC_MAX_BYTES,
  DOMAIN_RESOURCES,
  FinishImportToolInput,
  GetLatestImportOutput,
  IMPORT_ERROR_CODES,
  IMPORT_NOTE_LINKS_MAX,
  IMPORT_RETRY_QUEUE,
  IMPORT_TOTAL_MAX,
  ImportRetryPayload,
  ItemSourceInput,
  JOB_PAYLOAD_VERSION,
  MCP_TOOL_NAMES,
  RecordImportNoteInput,
  RecordImportNoteToolInput,
  RequestImportRetryInput,
  SOURCE_ACCOUNT_MAX,
  SOURCE_EXTERNAL_ID_MAX,
  TAG_IDS_MAX,
} from './index.ts';

const IMPORT = '019a0000-0000-7000-8000-000000007001';
const NOTE = '019a0000-0000-7000-8000-000000007002';
const WORKSPACE = '019a0000-0000-7000-8000-000000001100';
const ACTOR = '019a0000-0000-7000-8000-000000001002';
const LIST = '019a0000-0000-7000-8000-000000001101';
const SPACE = '019a0000-0000-7000-8000-000000001001';
const SOURCE = { system: 'obsidian', account: 'My vault', externalId: 'Projects/Plan.md' };
const KEY = 'key-1';

const IMPORTED = { importId: IMPORT, path: 'Projects/Plan.md', title: 'Plan', kind: 'doc', status: 'imported', ref: 'DOC-3' };
const FAILED = { importId: IMPORT, path: 'Studies/Postgres.md', title: 'Postgres', kind: 'doc', status: 'failed', errorCode: 'doc_too_large' };

function issuePaths(schema: { safeParse: (value: unknown) => { success: boolean; error?: { issues: { path: PropertyKey[] }[] } } }, value: unknown): string[] {
  const result = schema.safeParse(value);
  return result.success ? [] : (result.error?.issues.map((issue) => issue.path.map(String).join('.')) ?? []);
}

describe('[contracts:obsidian-import] the Obsidian import', () => {
  it('[contracts:obsidian-import] the three tools come after the plan tools, and an import is a not_found resource', () => {
    expect(MCP_TOOL_NAMES.slice(14, 17)).toEqual(['begin_import', 'record_import_note', 'finish_import']);
    expect(DOMAIN_RESOURCES).toContain('import');
  });

  it('[contracts:obsidian-import] the source accepts only obsidian and respects the vault and path limits', () => {
    expect(ItemSourceInput.parse({ ...SOURCE, account: '  My vault  ' })).toEqual(SOURCE);
    expect(ItemSourceInput.safeParse({ ...SOURCE, system: 'notion' }).success).toBe(false);
    expect(ItemSourceInput.safeParse({ ...SOURCE, account: '   ' }).success).toBe(false);
    expect(ItemSourceInput.safeParse({ ...SOURCE, account: 'a'.repeat(SOURCE_ACCOUNT_MAX + 1) }).success).toBe(false);
    expect(ItemSourceInput.safeParse({ ...SOURCE, account: 'a'.repeat(SOURCE_ACCOUNT_MAX) }).success).toBe(true);
    expect(ItemSourceInput.safeParse({ ...SOURCE, externalId: '' }).success).toBe(false);
    expect(ItemSourceInput.safeParse({ ...SOURCE, externalId: 'a'.repeat(SOURCE_EXTERNAL_ID_MAX + 1) }).success).toBe(false);
    expect(ItemSourceInput.safeParse({ ...SOURCE, externalId: 'a'.repeat(SOURCE_EXTERNAL_ID_MAX) }).success).toBe(true);
  });

  it('[contracts:obsidian-import] task and doc creation accept source and tags (both absent or null) and cap the tags', () => {
    const task = { listId: LIST, title: 'Task' };
    expect(CreateTaskInput.parse(task)).toEqual(task);
    expect(CreateTaskInput.parse({ ...task, source: null, tags: null })).toEqual({ ...task, source: null, tags: null });
    expect(CreateTaskInput.parse({ ...task, source: SOURCE, tags: ['mcp', 'v1 plan'] })).toEqual({ ...task, source: SOURCE, tags: ['mcp', 'v1 plan'] });
    const doc = { title: 'Doc', location: { kind: 'space', id: SPACE } };
    expect(CreateDocInput.parse(doc)).toEqual({ ...doc, contentMd: '' });
    expect(CreateDocInput.parse({ ...doc, source: SOURCE, tags: ['brain'] })).toMatchObject({ source: SOURCE, tags: ['brain'] });
    const tooMany = Array.from({ length: TAG_IDS_MAX + 1 }, (_, index) => `e${String(index)}`);
    expect(CreateTaskInput.safeParse({ ...task, tags: tooMany }).success).toBe(false);
    expect(CreateDocInput.safeParse({ ...doc, tags: tooMany }).success).toBe(false);
    expect(CreateDocInput.safeParse({ ...doc, tags: ['a'.repeat(41)] }).success).toBe(false);
    expect(CreateDocInput.safeParse({ ...doc, tags: [' '] }).success).toBe(false);
    expect(CreateTaskInput.safeParse({ ...task, source: { ...SOURCE, system: 'jira' } }).success).toBe(false);
  });

  it('[contracts:obsidian-import] begin_import caps the total and the vault, and the three tools carry the idempotency key', () => {
    expect(BeginImportInput.parse({ vault: ' Vault ', total: 0 })).toEqual({ vault: 'Vault', total: 0 });
    expect(BeginImportInput.safeParse({ vault: 'Vault', total: IMPORT_TOTAL_MAX }).success).toBe(true);
    expect(BeginImportInput.safeParse({ vault: 'Vault', total: IMPORT_TOTAL_MAX + 1 }).success).toBe(false);
    expect(BeginImportInput.safeParse({ vault: 'Vault', total: -1 }).success).toBe(false);
    expect(BeginImportInput.safeParse({ vault: 'Vault', total: 1.5 }).success).toBe(false);
    expect(BeginImportInput.safeParse({ vault: '', total: 1 }).success).toBe(false);
    expect(BeginImportToolInput.safeParse({ vault: 'Vault', total: 1 }).success).toBe(false);
    expect(BeginImportToolInput.parse({ vault: 'Vault', total: 1, idempotencyKey: KEY })).toEqual({ vault: 'Vault', total: 1, idempotencyKey: KEY });
    expect(FinishImportToolInput.safeParse({ importId: IMPORT }).success).toBe(false);
    expect(FinishImportToolInput.parse({ importId: IMPORT, idempotencyKey: KEY })).toEqual({ importId: IMPORT, idempotencyKey: KEY });
    expect(RecordImportNoteToolInput.safeParse(IMPORTED).success).toBe(false);
    expect(RecordImportNoteToolInput.safeParse({ ...IMPORTED, idempotencyKey: KEY }).success).toBe(true);
  });

  it('[contracts:obsidian-import] the imported note requires the ref and refuses the code, the raw content and the location, each at its own path', () => {
    expect(RecordImportNoteInput.safeParse(IMPORTED).success).toBe(true);
    expect(issuePaths(RecordImportNoteInput, { ...IMPORTED, ref: undefined })).toEqual(['ref']);
    expect(issuePaths(RecordImportNoteInput, { ...IMPORTED, ref: null })).toEqual(['ref']);
    expect(issuePaths(RecordImportNoteInput, { ...IMPORTED, errorCode: 'other' })).toEqual(['errorCode']);
    expect(issuePaths(RecordImportNoteInput, { ...IMPORTED, rawContent: '# text' })).toEqual(['rawContent']);
    expect(issuePaths(RecordImportNoteInput, { ...IMPORTED, location: { kind: 'list', id: LIST } })).toEqual(['location']);
    expect(issuePaths(RecordImportNoteInput, { ...IMPORTED, ref: undefined, errorCode: 'other', rawContent: 'x' })).toEqual(['ref', 'errorCode', 'rawContent']);
    expect(RecordImportNoteInput.safeParse({ ...IMPORTED, ref: 'TASK-9', kind: 'task', tags: ['a'], unresolvedLinks: ['Target'] }).success).toBe(true);
    expect(issuePaths(RecordImportNoteInput, { ...IMPORTED, ref: 'doc-3' })).toEqual(['ref']);
  });

  it('[contracts:obsidian-import] the failed note requires the code, refuses the ref and accepts the raw content and the location; the task only in a list', () => {
    expect(RecordImportNoteInput.safeParse(FAILED).success).toBe(true);
    const full = { ...FAILED, rawContent: '# text', location: { kind: 'folder', id: SPACE }, tags: ['a'], unresolvedLinks: ['B'] };
    expect(RecordImportNoteInput.safeParse(full).success).toBe(true);
    expect(issuePaths(RecordImportNoteInput, { ...FAILED, errorCode: undefined })).toEqual(['errorCode']);
    expect(issuePaths(RecordImportNoteInput, { ...FAILED, ref: 'DOC-3' })).toEqual(['ref']);
    expect(issuePaths(RecordImportNoteInput, { ...FAILED, errorCode: 'made-up' })).toEqual(['errorCode']);
    expect(issuePaths(RecordImportNoteInput, { ...FAILED, kind: 'task', location: { kind: 'space', id: SPACE } })).toEqual(['location.kind']);
    expect(RecordImportNoteInput.safeParse({ ...FAILED, kind: 'task', location: { kind: 'list', id: LIST } }).success).toBe(true);
    expect(RecordImportNoteInput.safeParse({ ...FAILED, status: 'almost' }).success).toBe(false);
    expect(RecordImportNoteInput.safeParse({ ...FAILED, kind: 'note' }).success).toBe(false);
  });

  it('[contracts:obsidian-import] the path, the raw content (in bytes) and the links respect the limits', () => {
    expect(RecordImportNoteInput.safeParse({ ...FAILED, path: '' }).success).toBe(false);
    expect(RecordImportNoteInput.safeParse({ ...FAILED, path: 'a'.repeat(1025) }).success).toBe(false);
    expect(RecordImportNoteInput.safeParse({ ...FAILED, path: 'a'.repeat(1024) }).success).toBe(true);
    expect(RecordImportNoteInput.safeParse({ ...FAILED, title: '   ' }).success).toBe(false);
    expect(RecordImportNoteInput.safeParse({ ...FAILED, rawContent: 'a'.repeat(DOC_MAX_BYTES) }).success).toBe(true);
    expect(RecordImportNoteInput.safeParse({ ...FAILED, rawContent: 'a'.repeat(DOC_MAX_BYTES + 1) }).success).toBe(false);
    expect(RecordImportNoteInput.safeParse({ ...FAILED, rawContent: 'é'.repeat(DOC_MAX_BYTES / 2 + 1) }).success).toBe(false);
    const links = Array.from({ length: IMPORT_NOTE_LINKS_MAX }, (_, index) => `Target ${String(index)}`);
    expect(RecordImportNoteInput.safeParse({ ...FAILED, unresolvedLinks: links }).success).toBe(true);
    expect(RecordImportNoteInput.safeParse({ ...FAILED, unresolvedLinks: [...links, 'one more'] }).success).toBe(false);
    expect(RecordImportNoteInput.safeParse({ ...FAILED, unresolvedLinks: [''] }).success).toBe(false);
    expect(RecordImportNoteInput.safeParse({ ...FAILED, unresolvedLinks: ['a'.repeat(501)] }).success).toBe(false);
    expect(RecordImportNoteInput.safeParse({ ...FAILED, tags: Array.from({ length: TAG_IDS_MAX + 1 }, (_, index) => `e${String(index)}`) }).success).toBe(false);
  });

  it('[contracts:obsidian-import] the error codes are only the agreed short ones', () => {
    expect(IMPORT_ERROR_CODES).toEqual([
      'doc_too_large',
      'description_too_large',
      'invalid_frontmatter',
      'unreadable',
      'location_not_found',
      'invalid_note',
      'quota_exhausted',
      'retry_failed',
      'other',
    ]);
    for (const code of IMPORT_ERROR_CODES) expect(code).toMatch(/^[a-z][a-z0-9_]*$/);
  });

  it('[contracts:obsidian-import] the retry request carries the job or the note, only one of the two', () => {
    expect(RequestImportRetryInput.safeParse({ importId: IMPORT }).success).toBe(true);
    expect(RequestImportRetryInput.safeParse({ noteId: NOTE }).success).toBe(true);
    expect(RequestImportRetryInput.safeParse({}).success).toBe(false);
    expect(RequestImportRetryInput.safeParse({ importId: IMPORT, noteId: NOTE }).success).toBe(false);
    const missing = RequestImportRetryInput.safeParse({});
    expect(missing.success ? [] : missing.error.issues.map((issue) => issue.message)).toEqual(['Provide either importId or noteId, only one of the two.']);
  });

  it('[contracts:obsidian-import] the import-retry queue payload is strict, with 1 to 100 notes', () => {
    expect(IMPORT_RETRY_QUEUE).toBe('import-retry');
    const payload = { version: JOB_PAYLOAD_VERSION, workspaceId: WORKSPACE, importId: IMPORT, actorId: ACTOR, noteIds: [NOTE] };
    expect(ImportRetryPayload.parse(payload)).toEqual(payload);
    expect(ImportRetryPayload.safeParse({ ...payload, extra: 1 }).success).toBe(false);
    expect(ImportRetryPayload.safeParse({ ...payload, noteIds: [] }).success).toBe(false);
    expect(ImportRetryPayload.safeParse({ ...payload, noteIds: Array.from({ length: 101 }, () => NOTE) }).success).toBe(false);
    expect(ImportRetryPayload.safeParse({ ...payload, noteIds: Array.from({ length: 100 }, () => NOTE) }).success).toBe(true);
    expect(ImportRetryPayload.safeParse({ ...payload, version: 2 }).success).toBe(false);
    expect(ImportRetryPayload.safeParse({ ...payload, actorId: 'x' }).success).toBe(false);
  });

  it('[contracts:obsidian-import] the screen read accepts a null job and never carries the raw content', () => {
    expect(GetLatestImportOutput.parse({ job: null })).toEqual({ job: null });
    const job = {
      id: IMPORT,
      vault: 'Vault',
      sessionId: '019a0000-0000-7000-8000-000000007003',
      sessionName: 'Import',
      agent: { id: ACTOR, name: 'Agent' },
      startedAt: '2026-11-19T12:00:00.000Z',
      finishedAt: null,
      total: 2,
      notes: [
        { id: NOTE, title: 'Plan', vaultPath: 'Plan.md', kind: 'doc', status: 'failed', targetRef: null, location: null, tags: [], unresolvedLinkCount: 0, errorCode: 'other', attempts: 1, rawContent: 'secret' },
      ],
      unresolvedLinks: [],
    };
    const parsed = GetLatestImportOutput.parse({ job });
    expect(JSON.stringify(parsed)).not.toContain('secret');
    expect(GetLatestImportOutput.safeParse({ job: { ...job, finishedAt: 'yesterday' } }).success).toBe(false);
  });
});
