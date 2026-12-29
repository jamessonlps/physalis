import { DOC_MAX_BYTES, type ValidationIssue } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  linkTargetDoc,
  normalizeBeginImportInput,
  normalizeFinishImportInput,
  normalizeRequestImportRetryInput,
  parseImportKey,
  planImportNote,
  refKind,
  retryErrorCode,
  retryIdempotencyKey,
  retryRequestFor,
  type RetryNote,
} from './imports.ts';
import { normalizeItemSource, normalizeItemTagNames } from '../../../shared/domain/index.ts';

const IMPORT = '019a0000-0000-7000-8000-000000007001';
const NOTE = '019a0000-0000-7000-8000-000000007002';
const SPACE = '019a0000-0000-7000-8000-000000001010';
const FOLDER = '019a0000-0000-7000-8000-000000001020';
const LIST = '019a0000-0000-7000-8000-000000001030';
const DECOMPOSED = 'Café';
const COMPOSED = 'Café';
const GROWS_IN_NFC = 'क़';

function issuesOf(run: () => unknown): ValidationIssue[] {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure && error.error.kind === 'validation') return error.error.issues;
    throw error;
  }
  throw new Error('did not refuse');
}

const SOURCE = { system: 'obsidian', account: 'Vault', externalId: 'Folder/Note.md' } as const;
const IMPORTED = { importId: IMPORT, path: 'Folder/Note.md', title: 'Note', kind: 'doc', status: 'imported', ref: 'DOC-3' };
const FAILED = { importId: IMPORT, path: 'Folder/Large.md', title: 'Large', kind: 'doc', status: 'failed', errorCode: 'doc_too_large' };

describe('[core:import-rules] the origin and the tags by name', () => {
  it('[core:import-rules] the origin puts the account and the external id in NFC; missing and null mean no origin', () => {
    expect(normalizeItemSource(undefined, [])).toBeNull();
    expect(normalizeItemSource(null, [])).toBeNull();
    expect(normalizeItemSource({ system: 'obsidian', account: DECOMPOSED, externalId: `${DECOMPOSED}.md` }, [])).toEqual({
      system: 'obsidian',
      account: COMPOSED,
      externalId: `${COMPOSED}.md`,
    });
  });

  it('[core:import-rules] the origin refuses what passes the limit after NFC and NUL, with the field path', () => {
    const issues: ValidationIssue[] = [];
    normalizeItemSource({ system: 'obsidian', account: GROWS_IN_NFC.repeat(101), externalId: GROWS_IN_NFC.repeat(513) }, issues);
    expect(issues).toEqual([
      { path: ['source', 'account'], code: 'too_big' },
      { path: ['source', 'externalId'], code: 'too_big' },
    ]);
    const nul: ValidationIssue[] = [];
    normalizeItemSource({ system: 'obsidian', account: 'a\u0000', externalId: 'b\u0000' }, nul);
    expect(nul.map((issue) => [issue.path.join('.'), issue.code])).toEqual([
      ['source.account', 'invalid_character'],
      ['source.externalId', 'invalid_character'],
    ]);
    const limit: ValidationIssue[] = [];
    normalizeItemSource({ system: 'obsidian', account: 'a'.repeat(200), externalId: 'b'.repeat(1024) }, limit);
    expect(limit).toEqual([]);
  });

  it('[core:import-rules] the tags stay in NFC, in the requested order, and a repeat ignores case and keeps the first spelling', () => {
    const issues: ValidationIssue[] = [];
    expect(normalizeItemTagNames(undefined, issues)).toEqual([]);
    expect(normalizeItemTagNames(null, issues)).toEqual([]);
    expect(normalizeItemTagNames(['Brain', DECOMPOSED, 'brain', 'BRAIN', COMPOSED.toLowerCase(), 'mcp'], issues)).toEqual(['Brain', COMPOSED, 'mcp']);
    expect(issues).toEqual([]);
  });

  it('[core:import-rules] a tag with NUL or longer than 40 characters after NFC is refused at tags.<n>', () => {
    const issues: ValidationIssue[] = [];
    normalizeItemTagNames(['ok', 'a\u0000', GROWS_IN_NFC.repeat(21)], issues);
    expect(issues).toEqual([
      { path: ['tags', '1'], code: 'invalid_character' },
      { path: ['tags', '2'], code: 'too_big' },
    ]);
  });

  it('[core:import-rules] begin_import puts the vault in NFC and refuses NUL and a total outside the limits', () => {
    expect(normalizeBeginImportInput({ vault: DECOMPOSED, total: 3 })).toEqual({ vault: COMPOSED, total: 3 });
    expect(issuesOf(() => normalizeBeginImportInput({ vault: 'a\u0000', total: 1 }))).toEqual([{ path: ['vault'], code: 'invalid_character' }]);
    expect(issuesOf(() => normalizeBeginImportInput({ vault: 'a', total: 5001 }))).toEqual([{ path: ['total'], code: 'too_big' }]);
    expect(normalizeFinishImportInput({ importId: IMPORT })).toEqual({ importId: IMPORT });
    expect(issuesOf(() => normalizeFinishImportInput({ importId: 'x' }))).toEqual([{ path: ['importId'], code: 'invalid_format' }]);
  });

  it('[core:import-rules] an empty idempotency key or one with spaces is refused at idempotencyKey', () => {
    expect(parseImportKey('import:1')).toBe('import:1');
    expect(issuesOf(() => parseImportKey('with space'))).toEqual([{ path: ['idempotencyKey'], code: 'invalid_format' }]);
  });
});

describe('[core:import-rules] the plan of the registered note', () => {
  it('[core:import-rules] the imported note carries the ref, the tags and the normalized links; what only applies to failed is left out', () => {
    expect(
      planImportNote({
        ...IMPORTED,
        path: `${DECOMPOSED}.md`,
        title: ` ${DECOMPOSED} `,
        tags: ['A', 'a', 'B'],
        unresolvedLinks: [' Plan ', 'plan', 'Another', 'PLAN'],
      }),
    ).toEqual({
      status: 'imported',
      importId: IMPORT,
      path: `${COMPOSED}.md`,
      title: COMPOSED,
      kind: 'doc',
      ref: 'DOC-3',
      tags: ['A', 'B'],
      links: ['Plan', 'Another'],
    });
    expect(planImportNote(IMPORTED)).toMatchObject({ tags: [], links: [] });
  });

  it('[core:import-rules] the failed note carries the code, the raw content and the location; without them, null', () => {
    expect(planImportNote(FAILED)).toEqual({
      status: 'failed',
      importId: IMPORT,
      path: 'Folder/Large.md',
      title: 'Large',
      kind: 'doc',
      errorCode: 'doc_too_large',
      rawContent: null,
      location: null,
      tags: [],
      links: [],
    });
    const full = planImportNote({ ...FAILED, rawContent: '# text', location: { kind: 'space', id: SPACE }, tags: ['x'], unresolvedLinks: ['Target'] });
    expect(full).toMatchObject({ rawContent: '# text', location: { kind: 'space', id: SPACE }, tags: ['x'], links: ['Target'] });
  });

  it('[core:import-rules] a field that is extra or missing for the status is a validation with the path; NUL in the content, the path and the title too', () => {
    expect(issuesOf(() => planImportNote({ ...IMPORTED, errorCode: 'other' }))).toEqual([{ path: ['errorCode'], code: 'custom' }]);
    expect(issuesOf(() => planImportNote({ ...FAILED, ref: 'DOC-1' }))).toEqual([{ path: ['ref'], code: 'custom' }]);
    expect(issuesOf(() => planImportNote({ ...FAILED, rawContent: 'a\u0000b' }))).toEqual([{ path: ['rawContent'], code: 'invalid_character' }]);
    expect(issuesOf(() => planImportNote({ ...IMPORTED, path: 'a\u0000', title: 'b\u0000' }))).toEqual([
      { path: ['path'], code: 'invalid_character' },
      { path: ['title'], code: 'invalid_character' },
    ]);
    expect(issuesOf(() => planImportNote({ ...IMPORTED, title: GROWS_IN_NFC.repeat(251) }))).toEqual([{ path: ['title'], code: 'too_big' }]);
    expect(issuesOf(() => planImportNote({ ...IMPORTED, unresolvedLinks: ['a\u0000'] }))).toEqual([{ path: ['unresolvedLinks', '0'], code: 'invalid_character' }]);
    expect(issuesOf(() => planImportNote({ ...IMPORTED, tags: ['a\u0000'] }))).toEqual([{ path: ['tags', '0'], code: 'invalid_character' }]);
  });

  it('[core:import-rules] raw content of exactly 1 MiB passes; the ref type comes from the prefix', () => {
    expect(planImportNote({ ...FAILED, rawContent: 'a'.repeat(DOC_MAX_BYTES) })).toMatchObject({ status: 'failed' });
    expect(refKind('DOC-3')).toBe('doc');
    expect(refKind('TASK-3')).toBe('task');
    expect(refKind('019a0000-0000-7000-8000-000000001100')).toBeNull();
    expect(planImportNote({ ...IMPORTED, ref: '019A0000-0000-7000-8000-000000001100' })).toMatchObject({ ref: '019a0000-0000-7000-8000-000000001100' });
  });
});

describe('[core:import-rules] the retry', () => {
  it('[core:import-rules] the curated failure code: doc size, description size, location, other validation and the rest', () => {
    expect(retryErrorCode({ kind: 'validation', issues: [{ path: ['contentMd'], code: 'too_big' }] })).toBe('doc_too_large');
    expect(retryErrorCode({ kind: 'validation', issues: [{ path: ['descriptionMd'], code: 'too_big' }] })).toBe('description_too_large');
    expect(retryErrorCode({ kind: 'validation', issues: [{ path: ['title'], code: 'too_big' }] })).toBe('invalid_note');
    expect(retryErrorCode({ kind: 'validation', issues: [{ path: ['contentMd'], code: 'invalid_character' }] })).toBe('invalid_note');
    expect(retryErrorCode({ kind: 'validation', issues: [{ path: ['source'], code: 'source_archived' }] })).toBe('invalid_note');
    for (const resource of ['space', 'folder', 'list'] as const) {
      expect(retryErrorCode({ kind: 'not_found', resource })).toBe('location_not_found');
    }
    expect(retryErrorCode({ kind: 'not_found', resource: 'task' })).toBe('retry_failed');
    expect(retryErrorCode({ kind: 'forbidden' })).toBe('retry_failed');
    expect(retryErrorCode({ kind: 'conflict', reason: 'idempotency' })).toBe('retry_failed');
  });

  const NOTE_BASE: RetryNote = {
    kind: 'doc',
    title: 'Note',
    vaultPath: 'Folder/Note.md',
    rawContent: '# Note',
    tags: ['a', 'b'],
    spaceId: SPACE,
    folderId: null,
    listId: null,
    errorCode: 'quota_exhausted',
  };

  it('[core:import-rules] the doc request carries the raw content, the location, the origin of the vault and of the path, and the tags', () => {
    expect(retryRequestFor(NOTE_BASE, 'Vault')).toEqual({
      kind: 'doc',
      input: { title: 'Note', location: { kind: 'space', id: SPACE }, contentMd: '# Note', source: SOURCE, tags: ['a', 'b'] },
    });
    expect(retryRequestFor({ ...NOTE_BASE, spaceId: null, folderId: FOLDER }, 'Vault')).toMatchObject({ input: { location: { kind: 'folder', id: FOLDER } } });
    expect(retryRequestFor({ ...NOTE_BASE, spaceId: null, listId: LIST }, 'Vault')).toMatchObject({ input: { location: { kind: 'list', id: LIST } } });
  });

  it('[core:import-rules] the task request carries the raw content as the description and the list', () => {
    expect(retryRequestFor({ ...NOTE_BASE, kind: 'task', spaceId: null, listId: LIST }, 'Vault')).toEqual({
      kind: 'task',
      input: { listId: LIST, title: 'Note', descriptionMd: '# Note', source: SOURCE, tags: ['a', 'b'] },
    });
  });

  it('[core:import-rules] without raw content or without a location the note fails again with the code it already had', () => {
    const again = { kind: 'unrecoverable', errorCode: 'quota_exhausted' };
    expect(retryRequestFor({ ...NOTE_BASE, rawContent: null }, 'Vault')).toEqual(again);
    expect(retryRequestFor({ ...NOTE_BASE, spaceId: null }, 'Vault')).toEqual(again);
    expect(retryRequestFor({ ...NOTE_BASE, kind: 'task', spaceId: null }, 'Vault')).toEqual(again);
    expect(retryRequestFor({ ...NOTE_BASE, kind: 'task', rawContent: null, listId: LIST }, 'Vault')).toEqual(again);
  });

  it('[core:import-rules] the retry key belongs to the note and to the next attempt', () => {
    expect(retryIdempotencyKey(NOTE, 0)).toBe(`import-retry:${NOTE}:1`);
    expect(retryIdempotencyKey(NOTE, 2)).toBe(`import-retry:${NOTE}:3`);
    expect(retryIdempotencyKey(NOTE, 0)).toMatch(/^[\x21-\x7e]+$/);
  });

  it('[core:import-rules] the retry request belongs to the job or to the note, only one of the two', () => {
    expect(normalizeRequestImportRetryInput({ importId: IMPORT })).toEqual({ importId: IMPORT, noteId: null });
    expect(normalizeRequestImportRetryInput({ noteId: NOTE })).toEqual({ importId: null, noteId: NOTE });
    expect(issuesOf(() => normalizeRequestImportRetryInput({}))).toEqual([{ path: [], code: 'custom' }]);
  });
});

describe('[core:import-rules] the target of a link with no target', () => {
  const DOCS = [
    { id: 'd1', title: 'v1 plan' },
    { id: 'd2', title: COMPOSED },
    { id: 'd3', title: 'Repeated' },
    { id: 'd4', title: 'repeated' },
  ];

  it('[core:import-rules] matches the doc with the same title, without alias or section, in NFC and case-insensitively', () => {
    expect(linkTargetDoc('v1 plan', DOCS)).toBe('d1');
    expect(linkTargetDoc('V1 plan', DOCS)).toBe('d1');
    expect(linkTargetDoc('v1 plan|the plan', DOCS)).toBe('d1');
    expect(linkTargetDoc('v1 plan#Decisions', DOCS)).toBe('d1');
    expect(linkTargetDoc('  v1 plan  ', DOCS)).toBe('d1');
    expect(linkTargetDoc(DECOMPOSED, DOCS)).toBe('d2');
  });

  it('[core:import-rules] zero or several docs with the title do not resolve; an empty target after removing the alias does not either', () => {
    expect(linkTargetDoc('Does not exist', DOCS)).toBeNull();
    expect(linkTargetDoc('Repeated', DOCS)).toBeNull();
    expect(linkTargetDoc('|only alias', DOCS)).toBeNull();
    expect(linkTargetDoc('#only section', DOCS)).toBeNull();
    expect(linkTargetDoc('v1 plan', [])).toBeNull();
  });
});
