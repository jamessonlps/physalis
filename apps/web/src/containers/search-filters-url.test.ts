import { hasSearchFilters, NO_SEARCH_FILTERS, type SearchFilters } from '@physalis/ui';
import { describe, expect, it } from 'vitest';

import { filterSearchOf, filtersFromSearch, knownListsOnly, searchFromFilters } from './search-filters-url';

const LIST_A = '00000000-0000-4000-8000-0000000000c1';
const LIST_B = '00000000-0000-4000-8000-0000000000c2';

describe('search filters in the URL', () => {
  it('without parameters, the search has no filter', () => {
    expect(filtersFromSearch({})).toEqual(NO_SEARCH_FILTERS);
    expect(searchFromFilters(NO_SEARCH_FILTERS)).toEqual({});
  });

  it('lists, status groups and the quick period leave the URL and come back to it', () => {
    for (const period of [{ kind: 'today' }, { kind: 'last-7-days' }, { kind: 'last-30-days' }] as const) {
      const filters: SearchFilters = { kind: 'all', listIds: [LIST_A, LIST_B], statusGroups: ['not-started', 'closed'], period };

      expect(filtersFromSearch(searchFromFilters(filters))).toEqual(filters);
    }
    expect(searchFromFilters({ kind: 'all', listIds: [LIST_A, LIST_B], statusGroups: ['closed', 'active'], period: { kind: 'last-7-days' } })).toEqual({
      lists: `${LIST_A},${LIST_B}`,
      status: 'active,closed',
      period: '7-days',
    });
  });

  it('the custom period carries the dates, and each end may be missing', () => {
    const custom = (from: string | null, to: string | null): SearchFilters => ({ ...NO_SEARCH_FILTERS, period: { kind: 'custom', from, to } });

    expect(searchFromFilters(custom('2026-11-01', '2026-11-09'))).toEqual({ period: 'custom', from: '2026-11-01', to: '2026-11-09' });
    expect(searchFromFilters(custom('2026-11-01', null))).toEqual({ period: 'custom', from: '2026-11-01' });
    expect(searchFromFilters(custom(null, '2026-11-09'))).toEqual({ period: 'custom', to: '2026-11-09' });
    expect(searchFromFilters(custom(null, null))).toEqual({ period: 'custom' });
    for (const filters of [custom('2026-11-01', '2026-11-09'), custom('2026-11-01', null), custom(null, '2026-11-09'), custom(null, null)]) {
      expect(filtersFromSearch(searchFromFilters(filters))).toEqual(filters);
    }
  });

  it('dates only count in the custom period', () => {
    expect(filtersFromSearch({ period: 'today', from: '2026-11-01', to: '2026-11-09' }).period).toEqual({ kind: 'today' });
    expect(filtersFromSearch({ from: '2026-11-01' }).period).toEqual({ kind: 'any' });
  });

  it('a value that belongs to no filter is ignored: a list that is not an id, an unknown group, an unknown period, an impossible date and wrong types', () => {
    expect(
      filtersFromSearch({ lists: `home,${LIST_A},${LIST_A},`, status: 'done,active,active', period: 'yesterday', from: '2026-11-01' }),
    ).toEqual({ kind: 'all', listIds: [LIST_A], statusGroups: ['active'], period: { kind: 'any' } });
    expect(filtersFromSearch({ period: 'custom', from: '2026-13-45', to: 'tomorrow' }).period).toEqual({ kind: 'custom', from: null, to: null });
    expect(filtersFromSearch({ lists: 12, status: ['active'], period: 7, from: 2026 })).toEqual(NO_SEARCH_FILTERS);
    expect(filtersFromSearch({ lists: '', status: '', period: '' })).toEqual(NO_SEARCH_FILTERS);
  });

  it('the router keeps only the filter parameters that count, in canonical form', () => {
    expect(filterSearchOf({ q: 'home', lists: `x,${LIST_B}`, status: 'closed,active', period: 'today', junk: 'a' })).toEqual({
      lists: LIST_B,
      status: 'active,closed',
      period: 'today',
    });
    expect(filterSearchOf({ q: 'home' })).toEqual({});
  });
});

describe('[web:search-web-type-in-url] the search type in the URL', () => {
  it('[web:search-web-type-in-url] ?type= is read and written: tasks and docs, and without the parameter both apply', () => {
    expect(filtersFromSearch({ type: 'tasks' }).kind).toBe('task');
    expect(filtersFromSearch({ type: 'docs' }).kind).toBe('doc');
    expect(filtersFromSearch({}).kind).toBe('all');
    expect(searchFromFilters({ ...NO_SEARCH_FILTERS, kind: 'task' })).toEqual({ type: 'tasks' });
    expect(searchFromFilters({ ...NO_SEARCH_FILTERS, kind: 'doc' })).toEqual({ type: 'docs' });
    expect(searchFromFilters(NO_SEARCH_FILTERS)).toEqual({});
    for (const kind of ['all', 'task', 'doc'] as const) {
      expect(filtersFromSearch(searchFromFilters({ ...NO_SEARCH_FILTERS, kind })).kind).toBe(kind);
    }
  });

  it('[web:search-web-type-in-url] a value of another type is ignored, like the other filters, and the router keeps only what counts', () => {
    for (const type of ['all', 'task', 'DOCS', 'task', '', 3, ['docs'], null]) {
      expect(filtersFromSearch({ type }).kind).toBe('all');
      expect(filterSearchOf({ q: 'home', type })).toEqual({});
    }
    expect(filterSearchOf({ q: 'home', type: 'docs', lists: LIST_A, junk: 1 })).toEqual({ type: 'docs', lists: LIST_A });
  });

  it('[web:search-web-type-in-url] "Clear filters" clears the type, and the type alone already counts as a filter', () => {
    const chosen: SearchFilters = { ...NO_SEARCH_FILTERS, kind: 'doc' };

    expect(hasSearchFilters(chosen)).toBe(true);
    expect(hasSearchFilters(NO_SEARCH_FILTERS)).toBe(false);
    expect(searchFromFilters(NO_SEARCH_FILTERS)).toEqual({});
    expect(filtersFromSearch(searchFromFilters(NO_SEARCH_FILTERS))).toEqual(NO_SEARCH_FILTERS);
  });

  it('[web:search-web-type-in-url] knownListsOnly keeps the type, with lists removed or not', () => {
    const filters: SearchFilters = { ...NO_SEARCH_FILTERS, kind: 'task', listIds: [LIST_A, LIST_B] };

    expect(knownListsOnly(filters, [LIST_A]).kind).toBe('task');
    expect(knownListsOnly(filters, [LIST_A, LIST_B])).toBe(filters);
  });
});

describe('[web:search-missing-list] a list that the hierarchy does not have, in the URL', () => {
  const LIST_C = '00000000-0000-4000-8000-0000000000c3';
  const GONE = '00000000-0000-4000-8000-0000000000c9';
  const filters: SearchFilters = { kind: 'doc', listIds: [LIST_B, GONE, LIST_A, LIST_C], statusGroups: ['closed'], period: { kind: 'last-7-days' } };

  it('[web:search-missing-list] removes only the unknown lists, keeps the order of the ones that stay, and does not touch the other filters', () => {
    expect(knownListsOnly(filters, [LIST_A, LIST_B, LIST_C])).toEqual({ kind: 'doc', listIds: [LIST_B, LIST_A, LIST_C], statusGroups: ['closed'], period: { kind: 'last-7-days' } });
    expect(knownListsOnly(filters, new Set([LIST_A]))).toEqual({ ...filters, listIds: [LIST_A] });
  });

  it('[web:search-missing-list] an archived list is one the hierarchy does not bring: it falls out, and with no known one left the search has no list filter', () => {
    expect(knownListsOnly(filters, [LIST_B, LIST_C]).listIds).toEqual([LIST_B, LIST_C]);
    expect(knownListsOnly(filters, []).listIds).toEqual([]);
    expect(knownListsOnly(filters, []).statusGroups).toEqual(['closed']);
  });

  it('[web:search-missing-list] with every list known, or with no list at all, returns the same filters (same identity)', () => {
    expect(knownListsOnly(filters, [LIST_A, LIST_B, LIST_C, GONE, 'another'])).toBe(filters);
    expect(knownListsOnly(NO_SEARCH_FILTERS, [])).toBe(NO_SEARCH_FILTERS);
  });
});
