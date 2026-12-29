import { LinkId, ReferencedItem, type ItemReference } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure, encodeCursor } from '../../../shared/domain/index.ts';
import {
  compareCandidates,
  compareReferences,
  mergeCandidates,
  normalizeItemReferencesInput,
  normalizeMentionCandidatesInput,
  originsOf,
  parseReferenceCenter,
  referencesAfter,
  referencesPage,
  referencesQueryHash,
  type SortableReference,
} from './item-references.ts';

const CENTER = '019a0000-0000-7000-8000-000000006001';
const OTHER_CENTER = '019a0000-0000-7000-8000-000000006002';
const A = '019a0000-0000-7000-8000-00000000600a';
const B = '019a0000-0000-7000-8000-00000000600b';
const C = '019a0000-0000-7000-8000-00000000600c';
const D = '019a0000-0000-7000-8000-00000000600d';
const LINK = '019a0000-0000-7000-8000-000000006100';
const PLACE = '019a0000-0000-7000-8000-000000006200';

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('did not fail');
}

const doc = (id: string, ref: string): ReferencedItem => ReferencedItem.parse({ kind: 'doc', id, ref, title: ref, location: { kind: 'space', id: PLACE } });

function row(id: string, updatedAt: string, linkId: string | null): SortableReference {
  const origins: ItemReference['origins'] = linkId === null ? ['mentions'] : ['linked'];
  const reference: ItemReference = { item: doc(id, 'DOC-1'), origins, linkId: linkId === null ? null : LinkId.parse(linkId) };
  return { reference, updatedAt };
}

describe('[core:item-references-rules] the pure rules of the references read', () => {
  it('[core:item-references-rules] the junction of the origins of one other end, in the order of REFERENCE_ORIGINS', () => {
    expect(originsOf({ linked: true, mentions: true, mentionedBy: true })).toEqual(['linked', 'mentions', 'mentioned_by']);
    expect(originsOf({ linked: false, mentions: false, mentionedBy: true })).toEqual(['mentioned_by']);
    expect(originsOf({ linked: true, mentions: false, mentionedBy: true })).toEqual(['linked', 'mentioned_by']);
    expect(originsOf({ linked: false, mentions: true, mentionedBy: false })).toEqual(['mentions']);
  });

  it('[core:item-references-rules] the order: linked first, then the most recently updated, then the id', () => {
    const rows = [
      row(A, '2026-12-10T10:00:00.000001Z', null),
      row(B, '2026-12-10T09:00:00.000000Z', LINK),
      row(C, '2026-12-10T10:00:00.000002Z', null),
      row(D, '2026-12-10T10:00:00.000001Z', null),
    ];
    const page = referencesPage(rows, { kind: null, cursor: null, limit: 10 }, CENTER, 4);
    expect(page.items.map((item) => item.item.id)).toEqual([B, C, A, D]);
    expect(page).toMatchObject({ itemId: CENTER, total: 4, nextCursor: null });
  });

  it('[core:item-references-rules] the comparison is a total order: the same reference is equal, the id breaks the tie both ways', () => {
    const [a, b] = [row(A, '2026-12-10T10:00:00.000001Z', null), row(B, '2026-12-10T10:00:00.000001Z', null)];
    expect(compareReferences(a, a)).toBe(0);
    expect(compareReferences(a, b)).toBe(-1);
    expect(compareReferences(b, a)).toBe(1);
    expect(compareReferences(row(A, '2026-12-10T09:00:00.000000Z', LINK), a)).toBe(-1);
  });

  it('[core:item-references-rules] the page cut at the limit gives a cursor that starts after the last one, bound to the center and the kind', () => {
    const rows = [row(A, '2026-12-10T10:00:00.000001Z', null), row(B, '2026-12-10T09:00:00.000000Z', LINK), row(C, '2026-12-10T08:00:00.000000Z', null)];
    const request = { kind: 'doc' as const, cursor: null, limit: 2 };
    const page = referencesPage(rows, request, CENTER, 3);
    expect(page.items.map((item) => item.item.id)).toEqual([B, A]);
    const cursor = page.nextCursor ?? '';
    expect(referencesAfter({ ...request, cursor }, CENTER)).toEqual({ l: false, u: '2026-12-10T10:00:00.000001Z', id: A });
    expect(failureOf(() => referencesAfter({ ...request, cursor }, OTHER_CENTER))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
    expect(failureOf(() => referencesAfter({ ...request, kind: null, cursor }, CENTER))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
    expect(failureOf(() => referencesAfter({ ...request, kind: 'task', cursor }, CENTER))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
    expect(failureOf(() => referencesAfter({ ...request, cursor: 'not-a-cursor' }, CENTER))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'invalid_cursor' }] });
    const malformed = encodeCursor(referencesQueryHash(CENTER, 'doc'), { l: false, u: 'yesterday', id: A });
    expect(failureOf(() => referencesAfter({ ...request, cursor: malformed }, CENTER))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'invalid_cursor' }] });
    expect(referencesAfter(request, CENTER)).toBeNull();
  });

  it('[core:item-references-rules] the limit normalizes to 50 and goes from 1 to 100', () => {
    expect(normalizeItemReferencesInput({})).toEqual({ kind: null, cursor: null, limit: 50 });
    expect(normalizeItemReferencesInput({ kind: 'task', cursor: 'x', limit: 100 })).toEqual({ kind: 'task', cursor: 'x', limit: 100 });
    expect(failureOf(() => normalizeItemReferencesInput({ limit: 0 }))).toMatchObject({ kind: 'validation', issues: [{ path: ['limit'] }] });
    expect(failureOf(() => normalizeItemReferencesInput({ limit: 101 }))).toMatchObject({ kind: 'validation', issues: [{ path: ['limit'] }] });
  });

  it('[core:item-references-rules] the center: an id or a ref of the kinds the read accepts, and the resource of its not_found', () => {
    expect(parseReferenceCenter(CENTER.toUpperCase(), 'any')).toEqual({ by: 'id', value: CENTER, kinds: ['task', 'doc'], resource: 'task' });
    expect(parseReferenceCenter('doc-7', 'any')).toEqual({ by: 'ref', value: 'DOC-7', kinds: ['doc'], resource: 'doc' });
    expect(parseReferenceCenter('TASK-3', 'any')).toEqual({ by: 'ref', value: 'TASK-3', kinds: ['task'], resource: 'task' });
    expect(parseReferenceCenter(CENTER, 'task')).toEqual({ by: 'id', value: CENTER, kinds: ['task'], resource: 'task' });
    expect(parseReferenceCenter(CENTER, 'doc')).toEqual({ by: 'id', value: CENTER, kinds: ['doc'], resource: 'doc' });
    expect(failureOf(() => parseReferenceCenter('DOC-7', 'task'))).toEqual({ kind: 'validation', issues: [{ path: ['task'], code: 'invalid_locator' }] });
    expect(failureOf(() => parseReferenceCenter('TASK-7', 'doc'))).toEqual({ kind: 'validation', issues: [{ path: ['doc'], code: 'invalid_locator' }] });
    expect(failureOf(() => parseReferenceCenter('FILE-1', 'any'))).toEqual({ kind: 'validation', issues: [{ path: ['ref'], code: 'invalid_locator' }] });
  });
});

describe('[core:mention-candidates-rules] the pure rules of the mention candidates', () => {
  it('[core:mention-candidates-rules] an empty q is no q, and without q only docs come', () => {
    expect(normalizeMentionCandidatesInput({ q: '   ' })).toEqual({ search: null, kinds: ['doc'], limit: 20 });
    expect(normalizeMentionCandidatesInput({})).toEqual({ search: null, kinds: ['doc'], limit: 20 });
    expect(normalizeMentionCandidatesInput({ kinds: ['task'] })).toEqual({ search: null, kinds: [], limit: 20 });
  });

  it('[core:mention-candidates-rules] the kinds lose their repeats and keep the canonical order', () => {
    expect(normalizeMentionCandidatesInput({ q: 'x', kinds: ['doc', 'task', 'doc'], limit: 5 }).kinds).toEqual(['task', 'doc']);
    expect(normalizeMentionCandidatesInput({ q: 'x', kinds: ['doc', 'doc'] }).kinds).toEqual(['doc']);
  });

  it('[core:mention-candidates-rules] the term is escaped for LIKE and the exact ref is recognized in any case', () => {
    expect(normalizeMentionCandidatesInput({ q: ' 50%_from\\x ' }).search).toEqual({ exactRef: null, likeText: '50\\%\\_from\\\\x' });
    expect(normalizeMentionCandidatesInput({ q: 'doc-12' }).search).toEqual({ exactRef: 'DOC-12', likeText: 'doc-12' });
    expect(normalizeMentionCandidatesInput({ q: 'Task-3' }).search).toEqual({ exactRef: 'TASK-3', likeText: 'Task-3' });
    expect(failureOf(() => normalizeMentionCandidatesInput({ q: 'a\u0000b' }))).toEqual({ kind: 'validation', issues: [{ path: ['q'], code: 'invalid_character' }] });
    expect(failureOf(() => normalizeMentionCandidatesInput({ limit: 21 }))).toMatchObject({ kind: 'validation', issues: [{ path: ['limit'] }] });
  });

  it('[core:mention-candidates-rules] the kinds are merged from the newest to the oldest, then by id', () => {
    const merged = mergeCandidates([
      { item: doc(A, 'DOC-1'), updatedAt: '2026-12-10T08:00:00.000000Z' },
      { item: doc(C, 'DOC-3'), updatedAt: '2026-12-10T09:00:00.000000Z' },
      { item: doc(B, 'DOC-2'), updatedAt: '2026-12-10T09:00:00.000000Z' },
      { item: doc(B, 'DOC-2'), updatedAt: '2026-12-10T09:00:00.000000Z' },
    ]);
    expect(merged.map((item) => item.id)).toEqual([B, B, C, A]);
    const tie = (first: string, second: string) =>
      mergeCandidates([
        { item: doc(first, 'DOC-1'), updatedAt: '2026-12-10T09:00:00.000000Z' },
        { item: doc(second, 'DOC-2'), updatedAt: '2026-12-10T09:00:00.000000Z' },
      ]).map((item) => item.id);
    expect(tie(D, A)).toEqual([A, D]);
    expect(tie(A, D)).toEqual([A, D]);
    const [older, newer] = [
      { item: doc(A, 'DOC-1'), updatedAt: '2026-12-10T08:00:00.000000Z' },
      { item: doc(B, 'DOC-2'), updatedAt: '2026-12-10T09:00:00.000000Z' },
    ];
    expect([compareCandidates(older, newer), compareCandidates(newer, older), compareCandidates(older, older)]).toEqual([1, -1, 0]);
    expect(compareCandidates(older, { ...older, item: doc(D, 'DOC-4') })).toBe(-1);
    expect(compareCandidates({ ...older, item: doc(D, 'DOC-4') }, older)).toBe(1);
  });
});
