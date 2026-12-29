import { describe, expect, it } from 'vitest';
import {
  CreateDocInput,
  DOC_MAX_BYTES,
  DOC_OPERATIONS,
  DOC_REF_PATTERN,
  DOC_REF_PREFIX,
  DOMAIN_RESOURCES,
  DocLocation,
  DocOutput,
  DocRef,
  DocSummary,
  HierarchyOutput,
  ListDocsInput,
  ListDocsOutput,
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
  RenameDocInput,
} from './index.ts';

const DOC = '019a0000-0000-7000-8000-000000009001';
const SPACE = '019a0000-0000-7000-8000-000000001001';
const FOLDER = '019a0000-0000-7000-8000-000000001010';
const LIST = '019a0000-0000-7000-8000-000000001100';
const ACTOR = '019a0000-0000-7000-8000-000000001002';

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
  agentEditors: [],
};

function without(value: Record<string, unknown>, field: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== field));
}

describe('docs', () => {
  it('[contracts:docs] the ref DOC-n accepts no leading zeros nor another case, and the operations list has the four names', () => {
    expect(DOC_REF_PREFIX).toBe('DOC');
    expect(DocRef.parse('DOC-1')).toBe('DOC-1');
    expect(DocRef.parse('DOC-907')).toBe('DOC-907');
    for (const value of ['DOC-0', 'DOC-01', 'doc-1', 'Doc-1', 'DOC-', 'DOC-1a', 'TASK-1', ' DOC-1']) {
      expect(DocRef.safeParse(value).success, value).toBe(false);
      expect(DOC_REF_PATTERN.test(value), value).toBe(false);
    }
    expect([...DOC_OPERATIONS]).toEqual([
      'create_doc',
      'rename_doc',
      'append_to_doc',
      'edit_doc',
      'restore_doc',
      'archive_doc',
      'delete_doc',
      'restore_doc_from_trash',
      'purge_doc',
      'move_doc',
      'restore_doc_version',
    ]);
    expect(DOMAIN_RESOURCES).toContain('doc');
  });

  it('[contracts:docs] the title is 1 to 500 characters, with no leading or trailing spaces, on creation and on rename', () => {
    const base = { location: { kind: 'space', id: SPACE } };
    expect(CreateDocInput.parse({ ...base, title: '  Notes  ' }).title).toBe('Notes');
    expect(RenameDocInput.parse({ title: '  Notes  ' }).title).toBe('Notes');
    for (const title of ['', '   ', 'x'.repeat(501)]) {
      expect(CreateDocInput.safeParse({ ...base, title }).success, title.length.toString()).toBe(false);
      expect(RenameDocInput.safeParse({ title }).success, title.length.toString()).toBe(false);
    }
    expect(CreateDocInput.safeParse({ ...base, title: 'x'.repeat(500) }).success).toBe(true);
    expect(CreateDocInput.parse({ ...base, title: 'Notes' }).contentMd).toBe('');
  });

  it('[contracts:docs] the location is one only, of one of the three kinds, with the id of the right kind', () => {
    expect(DocLocation.parse({ kind: 'list', id: LIST })).toEqual({ kind: 'list', id: LIST });
    expect(DocLocation.parse({ kind: 'folder', id: FOLDER })).toEqual({ kind: 'folder', id: FOLDER });
    expect(DocLocation.safeParse({ kind: 'workspace', id: SPACE }).success).toBe(false);
    expect(DocLocation.safeParse({ kind: 'space', id: 'not-a-uuid' }).success).toBe(false);
    expect(DocLocation.safeParse({ kind: 'space' }).success).toBe(false);
    expect(CreateDocInput.safeParse({ title: 'Notes' }).success).toBe(false);
  });

  it('[contracts:docs] the list accepts at most one location, with the page at the default and at the cap', () => {
    expect(ListDocsInput.parse({})).toEqual({ limit: PAGE_LIMIT_DEFAULT });
    expect(ListDocsInput.parse({ listId: LIST })).toEqual({ listId: LIST, limit: PAGE_LIMIT_DEFAULT });
    expect(ListDocsInput.safeParse({ spaceId: SPACE, folderId: FOLDER }).success).toBe(false);
    expect(ListDocsInput.safeParse({ spaceId: SPACE, listId: LIST }).success).toBe(false);
    expect(ListDocsInput.safeParse({ spaceId: SPACE, folderId: FOLDER, listId: LIST }).success).toBe(false);
    expect(ListDocsInput.safeParse({ limit: PAGE_LIMIT_MAX }).success).toBe(true);
    expect(ListDocsInput.safeParse({ limit: PAGE_LIMIT_MAX + 1 }).success).toBe(false);
    expect(ListDocsInput.safeParse({ limit: 0 }).success).toBe(false);
  });

  it('[contracts:docs] the content has the 1 MiB cap in UTF-8 bytes, not in characters', () => {
    const base = { title: 'Notes', location: { kind: 'space', id: SPACE } };
    expect(DOC_MAX_BYTES).toBe(1_048_576);
    expect(CreateDocInput.safeParse({ ...base, contentMd: 'a'.repeat(DOC_MAX_BYTES) }).success).toBe(true);
    const tooBig = CreateDocInput.safeParse({ ...base, contentMd: 'a'.repeat(DOC_MAX_BYTES + 1) });
    expect(tooBig.success).toBe(false);
    expect(CreateDocInput.safeParse({ ...base, contentMd: 'é'.repeat(DOC_MAX_BYTES / 2) }).success).toBe(true);
    const multibyte = CreateDocInput.safeParse({ ...base, contentMd: 'é'.repeat(DOC_MAX_BYTES / 2 + 1) });
    expect(multibyte.success).toBe(false);
    expect(multibyte.error?.issues.map((issue) => [issue.code, issue.path.join('.')])).toEqual([['too_big', 'contentMd']]);
    expect(CreateDocInput.safeParse({ ...base, contentMd: '😀'.repeat(DOC_MAX_BYTES / 4 + 1) }).success).toBe(false);
  });

  it('[contracts:docs] the summary and the open doc require the fields and the ref in the format', () => {
    expect(DocSummary.parse(SUMMARY)).toEqual(SUMMARY);
    expect(DocSummary.safeParse({ ...SUMMARY, ref: 'doc-1' }).success).toBe(false);
    expect(DocSummary.safeParse({ ...SUMMARY, revision: 0 }).success).toBe(false);
    expect(DocSummary.safeParse({ ...SUMMARY, wordCount: -1 }).success).toBe(false);
    expect(DocSummary.safeParse(without(SUMMARY, 'updatedByActorId')).success).toBe(false);
    const opened = { ...SUMMARY, contentMd: '# Notes', createdAt: '2026-11-15T11:00:00.000Z', createdByActorId: ACTOR };
    expect(DocOutput.parse(opened).contentMd).toBe('# Notes');
    expect(DocOutput.safeParse(SUMMARY).success).toBe(false);
    expect(ListDocsOutput.parse({ items: [SUMMARY], nextCursor: null }).items).toHaveLength(1);
  });

  it('[contracts:docs] the hierarchy requires the list of docs in space, folder and list', () => {
    const doc = { id: DOC, ref: 'DOC-1', title: 'Notes' };
    const list = { id: LIST, name: 'List', openCount: 0, statuses: [], docs: [doc] };
    const folder = { id: FOLDER, name: 'Folder', folders: [], lists: [list], docs: [] };
    const space = { id: SPACE, name: 'Space', folders: [folder], lists: [list], docs: [doc] };
    expect(HierarchyOutput.parse({ spaces: [space] }).spaces[0]?.docs).toEqual([doc]);
    expect(HierarchyOutput.safeParse({ spaces: [{ ...space, lists: [without(list, 'docs')] }] }).success).toBe(false);
    expect(HierarchyOutput.safeParse({ spaces: [{ ...space, folders: [without(folder, 'docs')] }] }).success).toBe(false);
    expect(HierarchyOutput.safeParse({ spaces: [without(space, 'docs')] }).success).toBe(false);
  });
});
