import { describe, expect, it } from 'vitest';
import { ArchivedDoc, DOC_OPERATIONS, ListArchivedDocsInput, ListArchivedDocsOutput, RestoreDocResponse, SEARCH_QUERY_MAX_LENGTH } from './index.ts';

const id = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;

function issuesOf(result: { success: boolean; error?: { issues: readonly { path: PropertyKey[]; code: string }[] } }) {
  expect(result.success).toBe(false);
  return (result.error?.issues ?? []).map((issue) => ({ path: issue.path.map(String).join('.'), code: issue.code }));
}

const archived = {
  id: id(1),
  ref: 'DOC-7',
  title: 'Meeting notes',
  location: { kind: 'list', id: id(30) },
  archivedAt: '2026-11-20T10:00:00.000Z',
  archivedByActorId: id(50),
};

describe('restore archived doc', () => {
  it('[contracts:restore-doc] restore_doc is a doc operation, after the editing ones and before the archive and trash ones', () => {
    expect(DOC_OPERATIONS.slice(0, 6)).toEqual(['create_doc', 'rename_doc', 'append_to_doc', 'edit_doc', 'restore_doc', 'archive_doc']);
  });

  it('[contracts:restore-doc] RestoreDocResponse carries id, ref and the new revision, starting at 2', () => {
    expect(RestoreDocResponse.parse({ id: id(1), ref: 'DOC-7', revision: 2 })).toEqual({ id: id(1), ref: 'DOC-7', revision: 2 });
    expect(issuesOf(RestoreDocResponse.safeParse({ id: id(1), ref: 'DOC-7', revision: 1 }))).toEqual([{ path: 'revision', code: 'too_small' }]);
    expect(issuesOf(RestoreDocResponse.safeParse({ id: id(1), ref: 'TASK-7', revision: 2 }))).toEqual([{ path: 'ref', code: 'invalid_format' }]);
    expect(issuesOf(RestoreDocResponse.safeParse({ id: id(1), revision: 2 }))).toEqual([{ path: 'ref', code: 'invalid_type' }]);
  });

  it('[contracts:restore-doc] ListArchivedDocsInput trims q, caps its length, and limit goes from 1 to 100 (50 when not given)', () => {
    expect(ListArchivedDocsInput.parse({})).toEqual({ limit: 50 });
    expect(ListArchivedDocsInput.parse({ q: '  minutes  ', limit: 100 })).toEqual({ q: 'minutes', limit: 100 });
    expect(ListArchivedDocsInput.parse({ q: 'x'.repeat(SEARCH_QUERY_MAX_LENGTH) }).q).toHaveLength(SEARCH_QUERY_MAX_LENGTH);

    expect(issuesOf(ListArchivedDocsInput.safeParse({ q: 'x'.repeat(SEARCH_QUERY_MAX_LENGTH + 1) }))).toEqual([{ path: 'q', code: 'too_big' }]);
    expect(issuesOf(ListArchivedDocsInput.safeParse({ limit: 0 }))).toEqual([{ path: 'limit', code: 'too_small' }]);
    expect(issuesOf(ListArchivedDocsInput.safeParse({ limit: 101 }))).toEqual([{ path: 'limit', code: 'too_big' }]);
    expect(issuesOf(ListArchivedDocsInput.safeParse({ cursor: '' }))).toEqual([{ path: 'cursor', code: 'too_small' }]);
  });

  it('[contracts:restore-doc] ArchivedDoc has no optional field and no doc text', () => {
    expect(ArchivedDoc.parse(archived)).toEqual(archived);
    for (const field of Object.keys(archived)) {
      const rest = Object.fromEntries(Object.entries(archived).filter(([key]) => key !== field));
      expect(issuesOf(ArchivedDoc.safeParse(rest)), field).toEqual([{ path: field, code: 'invalid_type' }]);
    }
    expect(issuesOf(ArchivedDoc.safeParse({ ...archived, archivedByActorId: null }))).toEqual([{ path: 'archivedByActorId', code: 'invalid_type' }]);
    expect(Object.keys(ArchivedDoc.parse({ ...archived, contentMd: 'text' }))).not.toContain('contentMd');
  });

  it('[contracts:restore-doc] the page carries items, cursor (or null) and the total', () => {
    expect(ListArchivedDocsOutput.parse({ items: [archived], nextCursor: null, total: 1 }).total).toBe(1);
    expect(issuesOf(ListArchivedDocsOutput.safeParse({ items: [], nextCursor: null }))).toEqual([{ path: 'total', code: 'invalid_type' }]);
    expect(issuesOf(ListArchivedDocsOutput.safeParse({ items: [], total: 0 }))).toEqual([{ path: 'nextCursor', code: 'invalid_type' }]);
  });
});
