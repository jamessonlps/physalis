import { DocId, DocRef, TaskId, type DomainError } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import {
  DOC_LOCATION_ARCHIVED,
  DOC_NOT_ARCHIVED,
  LIST_ARCHIVED_DOCS_OPERATION,
  locationArchivedFailure,
  normalizeListArchivedDocsInput,
  normalizeRestoreDocInput,
  planRestoreDoc,
  restoreDocLocator,
  RESTORE_DOC_OPERATION,
} from './archived-docs.ts';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { ArchivedDocCursorKey } from './cursor.ts';
import { ArchivedCursorKey, ListCursorKey } from '../../tasks/domain/cursor.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { requestHash } from '../../../shared/domain/index.ts';

const uuid = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const doc = (n: number) => DocId.parse(uuid(n));
const STAMP = '2026-11-20T10:00:00.123456Z';

function errorOf(fn: () => unknown): DomainError {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have thrown');
}

describe('[core:restore-doc-rules] restore archived doc', () => {
  it('[core:restore-doc-rules] the locator accepts the id and the ref in any case, and the ref comes out in uppercase', () => {
    expect(RESTORE_DOC_OPERATION).toBe('restore_doc');
    expect(normalizeRestoreDocInput(uuid(5))).toEqual({ doc: uuid(5) });
    expect(normalizeRestoreDocInput('DOC-12')).toEqual({ doc: 'DOC-12' });
    expect(normalizeRestoreDocInput(' doc-12 ')).toEqual({ doc: 'DOC-12' });
    expect(restoreDocLocator({ doc: 'DOC-12' })).toEqual({ by: 'ref', ref: 'DOC-12' });
    expect(restoreDocLocator({ doc: uuid(5) })).toEqual({ by: 'id', id: uuid(5) });
  });

  it('[core:restore-doc-rules] text that is neither a doc id nor a ref is invalid_locator at doc; a value that is not text is validation', () => {
    for (const bad of ['TASK-12', 'DOC-0', 'DOC-01', 'abc', '']) {
      expect(errorOf(() => normalizeRestoreDocInput(bad)), bad).toEqual({ kind: 'validation', issues: [{ path: ['doc'], code: 'invalid_locator' }] });
    }
    expect(errorOf(() => normalizeRestoreDocInput(12))).toEqual({ kind: 'validation', issues: [{ path: ['doc'], code: 'invalid_type' }] });
  });

  it('[core:restore-doc-rules] the normalized request gives the same hash for the same ref and another hash for another doc', () => {
    const hash = (value: string) => requestHash(RESTORE_DOC_OPERATION, normalizeRestoreDocInput(value));
    expect(hash('doc-12')).toBe(hash('DOC-12'));
    expect(hash('DOC-12')).not.toBe(hash('DOC-13'));
    expect(hash('DOC-12')).not.toBe(hash(uuid(5)));
    expect(hash('DOC-12')).toBe(hash('DOC-12'));
  });

  it('[core:restore-doc-rules] the plan returns the row with the archiving instant; absent is not_found doc and active is not_archived at doc', () => {
    const archivedAt = new Date('2026-11-20T10:00:00Z');
    const row = { id: doc(1), ref: DocRef.parse('DOC-1'), revision: 3, archivedAt };

    expect(planRestoreDoc(row)).toEqual(row);
    expect(errorOf(() => planRestoreDoc<typeof row>(undefined))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(DOC_NOT_ARCHIVED).toBe('not_archived');
    expect(errorOf(() => planRestoreDoc({ ...row, archivedAt: null }))).toEqual({ kind: 'validation', issues: [{ path: ['doc'], code: 'not_archived' }] });
  });

  it('[core:restore-doc-rules] archived location is validation location_archived at doc', () => {
    expect(DOC_LOCATION_ARCHIVED).toBe('location_archived');
    expect(locationArchivedFailure().error).toEqual({ kind: 'validation', issues: [{ path: ['doc'], code: 'location_archived' }] });
  });
});

describe('[core:archived-docs-cursor] query of the archived docs and cursor', () => {
  it('[core:archived-docs-cursor] q is trimmed, in NFC, and becomes a search (exact ref in any case and text with the LIKE wildcards escaped); without q, there is no search', () => {
    const query = normalizeListArchivedDocsInput({ q: '  résumé  ' });

    expect(query.search).toEqual({ exactRef: null, likeText: 'résumé' });
    expect(query.limit).toBe(50);
    expect(query.after).toBeNull();
    expect(normalizeListArchivedDocsInput({ q: ' doc-12 ' }).search).toEqual({ exactRef: 'DOC-12', likeText: 'doc-12' });
    expect(normalizeListArchivedDocsInput({ q: 'task-12' }).search).toEqual({ exactRef: null, likeText: 'task-12' });
    expect(normalizeListArchivedDocsInput({ q: '100%_\\' }).search?.likeText).toBe('100\\%\\_\\\\');
    expect(normalizeListArchivedDocsInput({ q: '   ' }).search).toBeNull();
    expect(normalizeListArchivedDocsInput({ limit: 7 }).limit).toBe(7);
  });

  it('[core:archived-docs-cursor] the hash depends only on the normalized q: spaces and NFC do not change it; another q changes it', () => {
    const base = normalizeListArchivedDocsInput({ q: 'résumé' }).queryHash;

    expect(normalizeListArchivedDocsInput({ q: '  résumé ' }).queryHash).toBe(base);
    expect(normalizeListArchivedDocsInput({ q: 're\u0301sume\u0301' }).queryHash).toBe(base);
    expect(normalizeListArchivedDocsInput({ q: 'Résumé' }).queryHash).not.toBe(base);
    expect(normalizeListArchivedDocsInput({}).queryHash).toBe(normalizeListArchivedDocsInput({ q: '  ' }).queryHash);
    expect(normalizeListArchivedDocsInput({}).queryHash).toBe(requestHash(LIST_ARCHIVED_DOCS_OPERATION, { q: null }));
  });

  it('[core:archived-docs-cursor] q with NUL is invalid_character at q; q too large is validation', () => {
    expect(errorOf(() => normalizeListArchivedDocsInput({ q: 'a\u0000b' }))).toEqual({ kind: 'validation', issues: [{ path: ['q'], code: 'invalid_character' }] });
    expect(errorOf(() => normalizeListArchivedDocsInput({ q: 'x'.repeat(201) }))).toEqual({ kind: 'validation', issues: [{ path: ['q'], code: 'too_big' }] });
  });

  it('[core:archived-docs-cursor] the cursor key keeps the microseconds and the id, and comes back the same in the next query', () => {
    const key = ArchivedDocCursorKey.parse({ c: STAMP, id: doc(7) });
    const hash = normalizeListArchivedDocsInput({ q: 'résumé' }).queryHash;
    const cursor = encodeCursor(hash, key);

    const next = normalizeListArchivedDocsInput({ q: 'résumé', cursor, limit: 10 });

    expect(next.after).toEqual({ c: STAMP, id: doc(7) });
    expect(next.after?.c).toBe('2026-11-20T10:00:00.123456Z');
    expect(ArchivedDocCursorKey.safeParse({ c: '2026-11-20T10:00:00.123Z', id: doc(7) }).success).toBe(false);
    expect(ArchivedDocCursorKey.safeParse({ c: STAMP, id: doc(7), extra: 1 }).success).toBe(false);
  });

  it('[core:archived-docs-cursor] cursor of another q is cursor_query_mismatch; text that is not a cursor and a key from another list are invalid_cursor', () => {
    const cursor = encodeCursor(normalizeListArchivedDocsInput({ q: 'résumé' }).queryHash, ArchivedDocCursorKey.parse({ c: STAMP, id: doc(7) }));
    const ofTasks = encodeCursor(requestHash('list_archived_tasks', { q: null }), ArchivedCursorKey.parse({ c: STAMP, id: TaskId.parse(uuid(7)) }));
    const otherKind = encodeCursor(
      normalizeListArchivedDocsInput({}).queryHash,
      ListCursorKey.parse({ s: 'manual', g: 0, sp: 'a0', si: uuid(1), tp: 'a0', id: uuid(7) }),
    );

    expect(errorOf(() => normalizeListArchivedDocsInput({ q: 'other', cursor }))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
    expect(errorOf(() => normalizeListArchivedDocsInput({ cursor }))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
    expect(errorOf(() => normalizeListArchivedDocsInput({ cursor: 'not-a-cursor' }))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'invalid_cursor' }] });
    expect(errorOf(() => normalizeListArchivedDocsInput({ cursor: otherKind }))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'invalid_cursor' }] });
    expect(errorOf(() => normalizeListArchivedDocsInput({ cursor: ofTasks }))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
  });
});
