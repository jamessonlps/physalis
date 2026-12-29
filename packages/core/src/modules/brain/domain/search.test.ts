import { DESCRIPTION_MAX_LENGTH, SEARCH_LIMIT_DEFAULT, SEARCH_LIMIT_MAX } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { SearchCursorKey } from './cursor.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { normalizeSearchInput } from './search.ts';
import { SEARCH_DESCRIPTION_LIMIT } from '../../../shared/domain/index.ts';

const TASK_ID = '019a0000-0000-7000-8000-000000001201';
const KEY = SearchCursorKey.parse({ x: false, r: '0.0607927', id: TASK_ID });

function issuesOf(value: unknown): unknown {
  try {
    normalizeSearchInput(value);
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have thrown');
}

describe('search description limit', () => {
  it('[core:search-description-limit] the search reaches the whole description: SEARCH_DESCRIPTION_LIMIT is DESCRIPTION_MAX_LENGTH (50,000)', () => {
    expect(SEARCH_DESCRIPTION_LIMIT).toBe(DESCRIPTION_MAX_LENGTH);
    expect(SEARCH_DESCRIPTION_LIMIT).toBe(50_000);
  });
});

describe('normalized search', () => {
  it('trims the edge spaces, puts it in NFC and uses the default limit', () => {
    expect(normalizeSearchInput({ q: '  Café  ' })).toMatchObject({ q: 'Café', limit: SEARCH_LIMIT_DEFAULT, exactRef: null, after: null });
  });

  it('recognizes when the term is a ref', () => {
    expect(normalizeSearchInput({ q: 'task-42', limit: 5 })).toMatchObject({ q: 'task-42', limit: 5, exactRef: 'TASK-42' });
  });

  it('empty or whitespace-only query is a validation error in q', () => {
    expect(issuesOf({ q: '' })).toEqual({ kind: 'validation', issues: [{ path: ['q'], code: 'too_small' }] });
    expect(issuesOf({ q: ' \t ' })).toEqual({ kind: 'validation', issues: [{ path: ['q'], code: 'too_small' }] });
  });

  it(`the limit goes from 1 to ${String(SEARCH_LIMIT_MAX)}`, () => {
    expect(normalizeSearchInput({ q: 'a', limit: SEARCH_LIMIT_MAX }).limit).toBe(SEARCH_LIMIT_MAX);
    expect(issuesOf({ q: 'a', limit: SEARCH_LIMIT_MAX + 1 })).toEqual({ kind: 'validation', issues: [{ path: ['limit'], code: 'too_big' }] });
    expect(issuesOf({ q: 'a', limit: 0 })).toEqual({ kind: 'validation', issues: [{ path: ['limit'], code: 'too_small' }] });
  });
});

const LIST_A = '019a0000-0000-7000-8000-00000000a001';
const LIST_B = '019a0000-0000-7000-8000-00000000b002';

describe('normalized search filters', () => {
  it('without filters, nothing is filtered', () => {
    expect(normalizeSearchInput({ q: 'a' })).toMatchObject({ listIds: null, statusGroups: null, updatedFrom: null, updatedTo: null, updatedBefore: null });
    expect(normalizeSearchInput({ q: 'a', listIds: [], statusGroups: [] })).toMatchObject({ listIds: null, statusGroups: null });
  });

  it('lists and groups become fixed-order sets, and the same request written another way has the same hash', () => {
    const one = normalizeSearchInput({ q: 'a', listIds: [LIST_B, LIST_A, LIST_B], statusGroups: ['closed', 'not_started', 'closed'] });
    const other = normalizeSearchInput({ q: 'a', listIds: [LIST_A, LIST_B], statusGroups: ['not_started', 'closed'] });

    expect(one).toMatchObject({ listIds: [LIST_A, LIST_B], statusGroups: ['not_started', 'closed'] });
    expect(one.queryHash).toBe(other.queryHash);
  });

  it('the period becomes canonical instants, and the end includes the last millisecond', () => {
    const normalized = normalizeSearchInput({ q: 'a', updatedFrom: '2026-11-01T03:00:00Z', updatedTo: '2026-11-02T02:59:59.999Z' });

    expect(normalized).toMatchObject({
      updatedFrom: '2026-11-01T03:00:00.000Z',
      updatedTo: '2026-11-02T02:59:59.999Z',
      updatedBefore: '2026-11-02T03:00:00.000Z',
    });
    expect(normalized.queryHash).toBe(normalizeSearchInput({ q: 'a', updatedFrom: '2026-11-01T03:00:00.000Z', updatedTo: '2026-11-02T02:59:59.999Z' }).queryHash);
  });

  it('an inverted period is a validation error in updatedTo, and an invalid list id in listIds', () => {
    expect(issuesOf({ q: 'a', updatedFrom: '2026-11-02T00:00:00Z', updatedTo: '2026-11-01T00:00:00Z' })).toEqual({
      kind: 'validation',
      issues: [{ path: ['updatedTo'], code: 'custom' }],
    });
    expect(issuesOf({ q: 'a', listIds: ['x'] })).toEqual({ kind: 'validation', issues: [{ path: ['listIds', '0'], code: 'invalid_format' }] });
  });

  it('[core:cursor] each filter changes the hash, and a cursor from another filter is refused', () => {
    const base = normalizeSearchInput({ q: 'trip' });
    const cursor = encodeCursor(base.queryHash, KEY);
    const others = [
      { listIds: [LIST_A] },
      { statusGroups: ['active'] },
      { updatedFrom: '2026-11-01T00:00:00Z' },
      { updatedTo: '2026-11-01T00:00:00Z' },
    ];

    for (const filter of others) {
      expect(normalizeSearchInput({ q: 'trip', ...filter }).queryHash).not.toBe(base.queryHash);
      expect(issuesOf({ q: 'trip', ...filter, cursor })).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
    }
    const filtered = normalizeSearchInput({ q: 'trip', listIds: [LIST_A] });
    expect(normalizeSearchInput({ q: 'trip', listIds: [LIST_A], cursor: encodeCursor(filtered.queryHash, KEY) }).after).toEqual(KEY);
  });
});

describe('[core:cursor] search cursor', () => {
  it('[core:cursor] the previous page\'s cursor becomes the starting key, and null or absent is the first page', () => {
    const first = normalizeSearchInput({ q: 'trip' });
    const cursor = encodeCursor(first.queryHash, KEY);

    expect(normalizeSearchInput({ q: 'trip', cursor }).after).toEqual(KEY);
    expect(normalizeSearchInput({ q: 'trip', cursor: null }).after).toBeNull();
    expect(first.after).toBeNull();
  });

  it('[core:cursor] the cursor is valid for the same term, even written with other spaces and with another page size', () => {
    const cursor = encodeCursor(normalizeSearchInput({ q: 'trip' }).queryHash, KEY);

    expect(normalizeSearchInput({ q: '  trip ', limit: 5, cursor }).after).toEqual(KEY);
    expect(normalizeSearchInput({ q: 'trip', limit: 50 }).queryHash).toBe(normalizeSearchInput({ q: 'trip' }).queryHash);
  });

  it('[core:cursor] the term changes the hash, and a cursor from another term is refused', () => {
    const cursor = encodeCursor(normalizeSearchInput({ q: 'trip' }).queryHash, KEY);

    expect(normalizeSearchInput({ q: 'budget' }).queryHash).not.toBe(normalizeSearchInput({ q: 'trip' }).queryHash);
    expect(issuesOf({ q: 'budget', cursor })).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
  });

  it('[core:cursor] text that is not a search cursor is refused as invalid_cursor', () => {
    expect(issuesOf({ q: 'trip', cursor: 'this-is-not-a-cursor' })).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'invalid_cursor' }] });
  });
});
