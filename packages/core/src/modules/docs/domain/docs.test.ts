import { DOC_MAX_BYTES, TITLE_MAX_LENGTH, type ValidationIssue } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { DocCursorKey, DocManualCursorKey } from './cursor.ts';
import {
  CREATE_DOC_OPERATION,
  docExcerpt,
  docRefFrom,
  docWordCount,
  formatDocRef,
  LIST_DOCS_OPERATION,
  normalizeCreateDocInput,
  normalizeListDocsInput,
  normalizeRenameDocInput,
  parseDocLocator,
  RENAME_DOC_OPERATION,
} from './docs.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { requestHash } from '../../../shared/domain/index.ts';

const SPACE = '019a0000-0000-7000-8000-000000001010';
const FOLDER = '019a0000-0000-7000-8000-000000001020';
const LIST = '019a0000-0000-7000-8000-000000001030';
const DOC = '019a0000-0000-7000-8000-000000009001';

const DECOMPOSED = 'Cafe\u0301';
const COMPOSED = 'Café';
const GROWS_IN_NFC = '\u0958';

function issuesOf(fn: () => unknown): ValidationIssue[] {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainFailure && error.error.kind === 'validation') return error.error.issues;
    throw error;
  }
  throw new Error('should have thrown a validation error');
}

const create = (fields: Record<string, unknown>) => normalizeCreateDocInput({ title: 'Notes', location: { kind: 'space', id: SPACE }, ...fields });

describe('[core:doc-input] request normalization', () => {
  it('[core:doc-input] the creation returns the title without the edge spaces and in NFC, the content in NFC and empty when absent, and the location as it came', () => {
    expect(create({ title: `  ${DECOMPOSED}\t`, contentMd: `# ${DECOMPOSED}` })).toEqual({
      title: COMPOSED,
      location: { kind: 'space', id: SPACE },
      contentMd: `# ${COMPOSED}`,
      source: null,
      tags: [],
    });
    expect(create({}).contentMd).toBe('');
    expect(create({ location: { kind: 'folder', id: FOLDER } }).location).toEqual({ kind: 'folder', id: FOLDER });
    expect(create({ location: { kind: 'list', id: LIST } }).location).toEqual({ kind: 'list', id: LIST });
  });

  it('[core:doc-input] the title has from 1 to 500 characters after trimming the edges and NFC; NUL is refused in title and in contentMd', () => {
    expect(create({ title: 'x'.repeat(TITLE_MAX_LENGTH) }).title).toHaveLength(TITLE_MAX_LENGTH);
    expect(create({ title: GROWS_IN_NFC.repeat(TITLE_MAX_LENGTH / 2) }).title).toHaveLength(TITLE_MAX_LENGTH);
    expect(issuesOf(() => create({ title: '   ' }))).toEqual([{ path: ['title'], code: 'too_small' }]);
    expect(issuesOf(() => create({ title: GROWS_IN_NFC.repeat(TITLE_MAX_LENGTH) }))).toEqual([{ path: ['title'], code: 'too_big' }]);
    expect(issuesOf(() => create({ title: 'a\u0000b' }))).toEqual([{ path: ['title'], code: 'invalid_character' }]);
    expect(issuesOf(() => create({ contentMd: 'a\u0000b' }))).toEqual([{ path: ['contentMd'], code: 'invalid_character' }]);
  });

  it('[core:doc-input] the content has up to 1 MiB in UTF-8 bytes, counted after NFC: what grows under NFC goes over the cap', () => {
    expect(create({ contentMd: 'a'.repeat(DOC_MAX_BYTES) }).contentMd).toHaveLength(DOC_MAX_BYTES);
    expect(create({ contentMd: 'é'.repeat(DOC_MAX_BYTES / 2) }).contentMd).toHaveLength(DOC_MAX_BYTES / 2);
    expect(issuesOf(() => create({ contentMd: 'a'.repeat(DOC_MAX_BYTES + 1) }))).toEqual([{ path: ['contentMd'], code: 'too_big' }]);
    expect(issuesOf(() => create({ contentMd: 'é'.repeat(DOC_MAX_BYTES / 2 + 1) }))).toEqual([{ path: ['contentMd'], code: 'too_big' }]);
    const growing = GROWS_IN_NFC.repeat(200_000);
    expect(Buffer.byteLength(growing, 'utf8')).toBeLessThan(DOC_MAX_BYTES);
    expect(issuesOf(() => create({ contentMd: growing }))).toEqual([{ path: ['contentMd'], code: 'too_big' }]);
  });

  it('[core:doc-input] a request with no title, no location, or that is not an object points at the field', () => {
    expect(issuesOf(() => normalizeCreateDocInput({ location: { kind: 'space', id: SPACE } }))).toEqual([{ path: ['title'], code: 'invalid_type' }]);
    expect(issuesOf(() => normalizeCreateDocInput({ title: 'x' })).map((issue) => issue.path)).toEqual([['location']]);
    expect(issuesOf(() => normalizeCreateDocInput(null))).toEqual([{ path: [], code: 'invalid_type' }]);
  });

  it('[core:doc-input] the ref DOC-n is formatted and read in any case, with spaces at the edges; other text is not a ref', () => {
    expect(formatDocRef(12)).toBe('DOC-12');
    expect(docRefFrom(' doc-12 ')).toBe('DOC-12');
    expect(docRefFrom('Doc-7')).toBe('DOC-7');
    for (const text of ['DOC-0', 'DOC-012', 'TASK-1', 'DOC-', 'DOC-1x', '']) expect(docRefFrom(text), text).toBeNull();
  });

  it('[core:doc-input] the locator accepts the id or the ref; other text is validation invalid_locator at doc', () => {
    expect(parseDocLocator(DOC)).toEqual({ by: 'id', id: DOC });
    expect(parseDocLocator('doc-12')).toEqual({ by: 'ref', ref: 'DOC-12' });
    for (const text of ['TASK-1', 'nothing', 'DOC-0', '']) {
      expect(issuesOf(() => parseDocLocator(text)), text).toEqual([{ path: ['doc'], code: 'invalid_locator' }]);
    }
  });

  it('[core:doc-input] renaming returns the locator and the title without the edge spaces and in NFC, with the creation rules', () => {
    expect(normalizeRenameDocInput('doc-3', { title: ` ${DECOMPOSED} ` })).toEqual({ locator: { by: 'ref', ref: 'DOC-3' }, title: COMPOSED });
    expect(normalizeRenameDocInput(DOC, { title: 'x' }).locator).toEqual({ by: 'id', id: DOC });
    expect(issuesOf(() => normalizeRenameDocInput(DOC, { title: '  ' }))).toEqual([{ path: ['title'], code: 'too_small' }]);
    expect(issuesOf(() => normalizeRenameDocInput(DOC, { title: GROWS_IN_NFC.repeat(TITLE_MAX_LENGTH) }))).toEqual([{ path: ['title'], code: 'too_big' }]);
    expect(issuesOf(() => normalizeRenameDocInput(DOC, { title: 'a\u0000' }))).toEqual([{ path: ['title'], code: 'invalid_character' }]);
    expect(issuesOf(() => normalizeRenameDocInput('nothing', { title: 'x' }))).toEqual([{ path: ['doc'], code: 'invalid_locator' }]);
    expect(issuesOf(() => normalizeRenameDocInput(42, { title: 'x' }))).toEqual([{ path: ['doc'], code: 'invalid_type' }]);
  });

  it('[core:doc-input] the list has the default page, the filter of one location and the limit cap; more than one location is validation', () => {
    expect(normalizeListDocsInput({})).toMatchObject({ location: null, limit: 50, after: null });
    expect(normalizeListDocsInput({ spaceId: SPACE, limit: 100 })).toMatchObject({ location: { kind: 'space', id: SPACE }, limit: 100 });
    expect(normalizeListDocsInput({ folderId: FOLDER }).location).toEqual({ kind: 'folder', id: FOLDER });
    expect(normalizeListDocsInput({ listId: LIST }).location).toEqual({ kind: 'list', id: LIST });
    expect(issuesOf(() => normalizeListDocsInput({ limit: 101 }))).toEqual([{ path: ['limit'], code: 'too_big' }]);
    expect(issuesOf(() => normalizeListDocsInput({ spaceId: SPACE, folderId: FOLDER }))).toEqual([{ path: [], code: 'custom' }]);
  });

  it('[core:doc-input] the list cursor holds only for the same location: the one from another location gives cursor_query_mismatch, and what is not a cursor gives invalid_cursor', () => {
    const first = normalizeListDocsInput({ spaceId: SPACE });
    const key = DocCursorKey.parse({ c: '2026-11-15T12:00:00.123456Z', id: DOC });
    const cursor = encodeCursor(first.queryHash, key);

    expect(normalizeListDocsInput({ spaceId: SPACE, cursor }).after).toEqual(key);
    expect(issuesOf(() => normalizeListDocsInput({ folderId: FOLDER, cursor }))).toEqual([{ path: ['cursor'], code: 'cursor_query_mismatch' }]);
    expect(normalizeListDocsInput({ spaceId: SPACE }, 'active').queryHash).toBe(first.queryHash);
    expect(issuesOf(() => normalizeListDocsInput({ spaceId: SPACE, cursor }, 'archived'))).toEqual([{ path: ['cursor'], code: 'cursor_query_mismatch' }]);
    const trash = normalizeListDocsInput({ spaceId: SPACE }, 'trash');
    expect(trash.queryHash).not.toBe(normalizeListDocsInput({ spaceId: SPACE }, 'archived').queryHash);
    expect(normalizeListDocsInput({ spaceId: SPACE, cursor: encodeCursor(trash.queryHash, key) }, 'trash').after).toEqual(key);
    expect(issuesOf(() => normalizeListDocsInput({ cursor }))).toEqual([{ path: ['cursor'], code: 'cursor_query_mismatch' }]);
    expect(issuesOf(() => normalizeListDocsInput({ spaceId: SPACE, cursor: 'garbage' }))).toEqual([{ path: ['cursor'], code: 'invalid_cursor' }]);
  });

  it('[core:doc-input] the order of the list: recent is the default and keeps the hash; manual needs a location and the active docs, has its own hash and its own cursor', () => {
    const recent = normalizeListDocsInput({ spaceId: SPACE });
    expect(recent.order).toBe('recent');
    expect(normalizeListDocsInput({ spaceId: SPACE }, 'active', 'recent').queryHash).toBe(recent.queryHash);
    const manual = normalizeListDocsInput({ listId: LIST }, 'active', 'manual');
    expect(manual).toMatchObject({ order: 'manual', location: { kind: 'list', id: LIST }, after: null });
    expect(manual.queryHash).toBe(requestHash(LIST_DOCS_OPERATION, { location: { kind: 'list', id: LIST }, order: 'manual' }));
    expect(manual.queryHash).not.toBe(normalizeListDocsInput({ listId: LIST }).queryHash);
    const key = DocManualCursorKey.parse({ p: 'a0', id: DOC });
    expect(normalizeListDocsInput({ listId: LIST, cursor: encodeCursor(manual.queryHash, key) }, 'active', 'manual').after).toEqual(key);
    const recentOfList = normalizeListDocsInput({ listId: LIST });
    expect(issuesOf(() => normalizeListDocsInput({ listId: LIST, cursor: encodeCursor(recentOfList.queryHash, DocCursorKey.parse({ c: '2026-11-15T12:00:00.123456Z', id: DOC })) }, 'active', 'manual'))).toEqual([
      { path: ['cursor'], code: 'cursor_query_mismatch' },
    ]);
    expect(issuesOf(() => normalizeListDocsInput({ listId: LIST, cursor: encodeCursor(manual.queryHash, key) }))).toEqual([{ path: ['cursor'], code: 'cursor_query_mismatch' }]);
    expect(issuesOf(() => normalizeListDocsInput({}, 'active', 'manual'))).toEqual([{ path: ['order'], code: 'order_requires_location' }]);
    expect(issuesOf(() => normalizeListDocsInput({ listId: LIST }, 'archived', 'manual'))).toEqual([{ path: ['order'], code: 'order_requires_active' }]);
    expect(issuesOf(() => normalizeListDocsInput({ listId: LIST }, 'trash', 'manual'))).toEqual([{ path: ['order'], code: 'order_requires_active' }]);
  });

  it('[core:doc-input] the query hash changes with the location and its type, and the operations have the contract names', () => {
    const hashes = [{}, { spaceId: SPACE }, { folderId: SPACE }, { listId: SPACE }].map((filter) => normalizeListDocsInput(filter).queryHash);
    expect(new Set(hashes).size).toBe(4);
    expect(normalizeListDocsInput({ spaceId: SPACE }).queryHash).toBe(requestHash(LIST_DOCS_OPERATION, { location: { kind: 'space', id: SPACE } }));
    expect([CREATE_DOC_OPERATION, RENAME_DOC_OPERATION, LIST_DOCS_OPERATION]).toEqual(['create_doc', 'rename_doc', 'list_docs']);
  });
});

describe('[core:doc-text] summary and word count', () => {
  it('[core:doc-text] the empty doc has no summary nor words, and text without markup comes out as it is', () => {
    expect(docExcerpt('')).toBe('');
    expect(docWordCount('')).toBe(0);
    expect(docWordCount('   \n\n  ')).toBe(0);
    expect(docExcerpt('A simple sentence.')).toBe('A simple sentence.');
    expect(docWordCount('A simple sentence.')).toBe(3);
  });

  it('[core:doc-text] code blocks and images come out of the text; a link keeps its label; a wikilink keeps the label or the target', () => {
    expect(docExcerpt('Before\n```ts\nconst x = 1;\n```\nAfter')).toBe('Before After');
    expect(docExcerpt('See ![logo](https://x.test/a.png) here')).toBe('See here');
    expect(docExcerpt('Read [the guide](https://x.test) now')).toBe('Read the guide now');
    expect(docExcerpt('See [[Loose Note]] and [[Target|label]]')).toBe('See Loose Note and label');
    expect(docWordCount('Read [the guide](https://x.test) now')).toBe(4);
  });

  it('[core:doc-text] heading, list, numbered list and quote lose their marker; emphasis, inline code, backslashes and pipes come out', () => {
    expect(docExcerpt('# Title\n\n## Section')).toBe('Title Section');
    expect(docExcerpt('- one\n* two\n+ three\n1. four\n> quote')).toBe('one two three four quote');
    expect(docExcerpt('**bold** _italic_ `code` | table')).toBe('bold italic code table');
    expect(docWordCount('# Title\n\n- one\n- two')).toBe(3);
  });

  it('[core:doc-text] the summary has 180 characters and ends with an ellipsis when the text is longer; the exact limit stays whole', () => {
    expect(docExcerpt('a'.repeat(180))).toBe('a'.repeat(180));
    expect(docExcerpt('a'.repeat(181))).toBe(`${'a'.repeat(180)}…`);
    expect(docExcerpt(`${'a'.repeat(178)} b`)).toBe(`${'a'.repeat(178)} b`);
    expect(docExcerpt(`${'a'.repeat(178)} bb`)).toBe(`${'a'.repeat(178)} b…`);
    expect(docExcerpt(`${'a'.repeat(179)} bb`)).toBe(`${'a'.repeat(179)}…`);
    expect(docExcerpt('abcdef', 3)).toBe('abc…');
    expect(docWordCount(Array.from({ length: 500 }, () => 'word').join(' '))).toBe(500);
  });
});
