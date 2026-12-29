import { describe, expect, it } from 'vitest';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  assertCursorLayers,
  chunkBody,
  docRefFrom,
  fuseCandidates,
  normalizeHybridSearch,
  pageOfFusion,
  RRF_K,
  searchLayers,
  SEMANTIC_LEAD_MAX,
  semanticLead,
  type CandidateList,
  type SearchCandidate,
} from './search-fusion.ts';

const id = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const task = (n: number, chunkId: string | null = null): SearchCandidate => ({ kind: 'task', id: id(n), chunkId });
const doc = (n: number, chunk: number): SearchCandidate => ({ kind: 'doc', id: id(n), chunkId: id(1000 + chunk) });

function failureOf(attempt: () => unknown): unknown {
  try {
    attempt();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

describe('[core:rrf-stable-order] RRF merge', () => {
  it('[core:rrf-stable-order] k = 60: the score is the sum of 1/(60 + position); an item in two lists rises', () => {
    expect(RRF_K).toBe(60);
    const lists: CandidateList[] = [
      { layer: 'lexical', candidates: [task(1), task(2), task(3)] },
      { layer: 'semantic', candidates: [task(3, id(2003)), doc(4, 1)] },
    ];
    const fused = fuseCandidates(lists, null);
    expect(fused.map((hit) => hit.id)).toEqual([id(3), id(1), id(2), id(4)]);
    expect(fused[0]?.score).toBeCloseTo(1 / 63 + 1 / 61, 12);
    expect(fused[1]?.score).toBe(1 / 61);
    expect(fused.map((hit) => hit.matched)).toEqual([['lexical', 'semantic'], ['lexical'], ['lexical'], ['semantic']]);
    expect(fused[0]?.chunks).toEqual({ semantic: id(2003) });
    expect(fused[3]).toMatchObject({ kind: 'doc', chunks: { semantic: id(1001) }, exact: false });
    const twoSpaces = fuseCandidates(
      [
        { layer: 'semantic', candidates: [doc(5, 1), doc(6, 2)] },
        { layer: 'semantic', candidates: [doc(6, 3), doc(5, 4)] },
      ],
      null,
    );
    expect(twoSpaces.map((hit) => [hit.id, hit.chunks.semantic])).toEqual([
      [id(5), id(1001)],
      [id(6), id(1003)],
    ]);
    expect(twoSpaces[0]?.score).toBeCloseTo(1 / 61 + 1 / 62, 12);
  });

  it('[core:rrf-stable-order] the exact ref comes first, even outside the lists; a tie is broken by the id; same input, same order', () => {
    const lists: CandidateList[] = [
      { layer: 'lexical', candidates: [task(9), task(5)] },
      { layer: 'lexical', candidates: [doc(7, 1), doc(8, 2)] },
      { layer: 'semantic', candidates: [doc(8, 3), doc(8, 4)] },
    ];
    const exact = { kind: 'doc' as const, id: id(6) };
    const first = fuseCandidates(lists, exact);
    expect(first.map((hit) => hit.id)).toEqual([id(6), id(8), id(7), id(9), id(5)]);
    expect(first[0]).toMatchObject({ exact: true, score: 0, matched: ['lexical'], chunks: {} });
    expect(first[1]?.score).toBeCloseTo(1 / 62 + 1 / 61, 12);
    expect(first[1]?.chunks).toEqual({ lexical: id(1002), semantic: id(1003) });
    expect(first[2]?.score).toBe(first[3]?.score);
    expect(fuseCandidates(lists, exact)).toEqual(first);
    expect(fuseCandidates([...lists].reverse(), exact).map((hit) => hit.id)).toEqual(first.map((hit) => hit.id));
    expect(fuseCandidates(lists, { kind: 'task', id: id(5) })[0]).toMatchObject({ id: id(5), exact: true, score: 1 / 62 });
  });

  it('[core:rrf-stable-order] empty lists give an empty merge', () => {
    expect(fuseCandidates([], null)).toEqual([]);
    expect(fuseCandidates([{ layer: 'lexical', candidates: [] }, { layer: 'semantic', candidates: [] }], null)).toEqual([]);
  });
});

describe('[core:search-fusion-cursor] keyset over the merge', () => {
  const lists: CandidateList[] = [{ layer: 'lexical', candidates: [1, 2, 3, 4, 5].map((n) => task(n)) }, { layer: 'semantic', candidates: [task(3), task(6)] }];
  const exact = { kind: 'task' as const, id: id(4) };
  const fused = fuseCandidates(lists, exact);

  it('[core:search-fusion-cursor] the pages after the key neither repeat nor skip, and the last one has no cursor', () => {
    const base = normalizeHybridSearch({ q: 'script', limit: 2 });
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const search = normalizeHybridSearch({ q: 'script', limit: 2, cursor });
      assertCursorLayers(search.after, ['lexical', 'semantic']);
      const page = pageOfFusion(fused, search, ['lexical', 'semantic']);
      seen.push(...page.hits.map((hit) => hit.id));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(seen).toEqual(fused.map((hit) => hit.id));
    expect(seen[0]).toBe(id(4));
    expect(pageOfFusion(fused, { ...base, limit: 50 }, ['lexical']).nextCursor).toBeNull();
    expect(pageOfFusion([], base, ['lexical'])).toEqual({ hits: [], nextCursor: null });
  });

  it('[core:search-fusion-cursor] a cursor from another term, filter or kinds is cursor_query_mismatch; a malformed one is invalid_cursor', () => {
    const page = pageOfFusion(fused, normalizeHybridSearch({ q: 'script', limit: 2 }), ['lexical']);
    const cursor = page.nextCursor;
    const mismatch = { kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] };
    for (const other of [{ q: 'other' }, { q: 'script', kinds: ['doc'] }, { q: 'script', statusGroups: ['closed'] }, { q: 'script', listIds: [id(77)] }, { q: 'script', updatedFrom: '2026-11-01T00:00:00Z' }]) {
      expect(failureOf(() => normalizeHybridSearch({ ...other, cursor }))).toEqual(mismatch);
    }
    expect(normalizeHybridSearch({ q: ' script ', kinds: ['doc', 'task'], limit: 9, cursor }).after?.l).toEqual(['lexical']);
    expect(normalizeHybridSearch({ q: 'script', kinds: [], cursor }).after).not.toBeNull();
    const invalid = { kind: 'validation', issues: [{ path: ['cursor'], code: 'invalid_cursor' }] };
    expect(failureOf(() => normalizeHybridSearch({ q: 'script', cursor: '###' }))).toEqual(invalid);
    const hash = normalizeHybridSearch({ q: 'script' }).queryHash;
    expect(failureOf(() => normalizeHybridSearch({ q: 'script', cursor: encodeCursor(hash, { x: false, s: 'a lot', id: id(1), l: ['lexical'] }) }))).toEqual(invalid);
  });

  it('[core:search-fusion-cursor] layers different from the cursor\'s give cursor_stale', () => {
    const search = normalizeHybridSearch({ q: 'script', limit: 2 });
    const cursor = pageOfFusion(fused, search, ['lexical', 'semantic']).nextCursor;
    const after = normalizeHybridSearch({ q: 'script', limit: 2, cursor }).after;
    const stale = { kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_stale' }] };
    expect(failureOf(() => {
      assertCursorLayers(after, ['lexical']);
    })).toEqual(stale);
    const lexicalCursor = pageOfFusion(fused, search, ['lexical']).nextCursor;
    const lexicalAfter = normalizeHybridSearch({ q: 'script', cursor: lexicalCursor }).after;
    expect(failureOf(() => {
      assertCursorLayers(lexicalAfter, ['lexical', 'semantic']);
    })).toEqual(stale);
    expect(failureOf(() => {
      assertCursorLayers({ x: false, s: '1', id: id(1), l: ['semantic'] }, ['lexical']);
    })).toEqual(stale);
    expect(() => {
      assertCursorLayers(null, ['lexical']);
    }).not.toThrow();
  });

  it('[core:search-fusion-cursor] the task or doc ref, in any case, becomes the exact ref; an inverted period is a validation error', () => {
    expect(normalizeHybridSearch({ q: 'task-12' }).exactRef).toBe('TASK-12');
    expect(normalizeHybridSearch({ q: ' doc-3 ' }).exactRef).toBe('DOC-3');
    expect(normalizeHybridSearch({ q: 'script' }).exactRef).toBeNull();
    expect(docRefFrom('DOC-0')).toBeNull();
    expect(normalizeHybridSearch({ q: 'a', updatedTo: '2026-11-09T00:00:00Z' }).updatedBefore).toBe('2026-11-09T00:00:00.001Z');
    expect(normalizeHybridSearch({ q: 'a' }).kinds).toEqual(['task', 'doc']);
    expect(normalizeHybridSearch({ q: 'a', kinds: ['doc'], statusGroups: ['closed', 'active', 'closed'], listIds: [id(2), id(1), id(2)] })).toMatchObject({
      kinds: ['doc'],
      statusGroups: ['active', 'closed'],
      listIds: [id(1), id(2)],
    });
    expect(failureOf(() => normalizeHybridSearch({ q: 'a', updatedFrom: '2026-11-10T00:00:00Z', updatedTo: '2026-11-09T00:00:00Z' }))).toMatchObject({ kind: 'validation' });
  });
});

describe('[core:search-layers] degraded, layers and the doc snippet', () => {
  it('[core:search-layers] no space, one that fails, both failing, one that answers and another that fails', () => {
    expect(searchLayers([])).toEqual({ degraded: false, layers: ['lexical'] });
    expect(searchLayers(['failed'])).toEqual({ degraded: true, layers: ['lexical'] });
    expect(searchLayers(['failed', 'failed'])).toEqual({ degraded: true, layers: ['lexical'] });
    expect(searchLayers(['ok'])).toEqual({ degraded: false, layers: ['lexical', 'semantic'] });
    expect(searchLayers(['ok', 'failed'])).toEqual({ degraded: true, layers: ['lexical', 'semantic'] });
    expect(searchLayers(['ok', 'ok'])).toEqual({ degraded: false, layers: ['lexical', 'semantic'] });
  });

  it('[core:search-layers] the chunk body without the context header', () => {
    expect(chunkBody('Doc DOC-3 · Manual › Garage\n\nHow to open.\n\nAnd close.')).toBe('How to open.\n\nAnd close.');
    expect(chunkBody('Doc DOC-3 · Title only')).toBe('');
  });

  it('[core:search-layers] the start of the body, without Markdown, cut at 200 characters with an ellipsis', () => {
    expect(semanticLead('')).toBeNull();
    expect(semanticLead('**   **')).toBeNull();
    expect(semanticLead('# Title\n\nThe **cat** sleeps on the [sofa](https://x.com).')).toEqual([{ text: 'Title The cat sleeps on the sofa.', match: false }]);
    const long = `${'word '.repeat(40)}end`;
    const [part] = semanticLead(long) ?? [];
    expect(part?.match).toBe(false);
    expect(part?.text.endsWith('…')).toBe(true);
    expect(Array.from(new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(part?.text ?? '')).length).toBeLessThanOrEqual(SEMANTIC_LEAD_MAX + 1);
    expect(semanticLead('a'.repeat(SEMANTIC_LEAD_MAX))).toEqual([{ text: 'a'.repeat(SEMANTIC_LEAD_MAX), match: false }]);
    const emoji = semanticLead('👍🏽'.repeat(SEMANTIC_LEAD_MAX + 5));
    expect(emoji?.[0]?.text).toBe(`${'👍🏽'.repeat(SEMANTIC_LEAD_MAX)}…`);
  });
});

describe('[core:locale-neutral-segmentation] the snippet cut without a fixed language', () => {
  it('[core:locale-neutral-segmentation] a decomposed accent is never split, as in Portuguese', () => {
    const decomposed = 'a\u0303';
    expect(semanticLead(decomposed.repeat(SEMANTIC_LEAD_MAX + 5))).toEqual([{ text: `${decomposed.repeat(SEMANTIC_LEAD_MAX)}…`, match: false }]);
  });
});
