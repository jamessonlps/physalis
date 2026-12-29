import type { SearchFilters } from '@physalis/ui';
import { useMemo } from 'react';

import { paletteSearchOf, searchItems } from './selectors/search';
import type { PaletteSearch, QueryResult, SearchData, DataHooks } from '../hook-types';
import { useAppState, useSimulatedPending, PENDING, success } from './shared';

function useSearch(query: string, filters: SearchFilters): QueryResult<SearchData> {
  const state = useAppState();
  const pending = useSimulatedPending(`search:${query}:${JSON.stringify(filters)}`, state.simulation.slow && query.trim() !== '');
  const data = useMemo((): SearchData => ({ ...searchItems(state, query, filters), restarted: 0 }), [state, query, filters]);
  return pending ? PENDING : success(data);
}

const NO_PALETTE_SEARCH: PaletteSearch = { tasks: [], docs: [], degraded: false, loading: false, error: false };

function usePaletteSearch(query: string): PaletteSearch {
  const state = useAppState();
  const pending = useSimulatedPending(`palette:${query}`, state.simulation.slow && query.trim() !== '');
  const found = useMemo((): PaletteSearch => ({ ...paletteSearchOf(state, query), loading: false, error: false }), [state, query]);
  if (query.trim() === '') return NO_PALETTE_SEARCH;
  return pending ? { ...NO_PALETTE_SEARCH, loading: true } : found;
}

export const searchHooks: Pick<DataHooks, 'useSearch' | 'usePaletteSearch'> = { useSearch, usePaletteSearch };
