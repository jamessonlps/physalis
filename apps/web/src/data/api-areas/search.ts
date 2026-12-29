import { skipToken, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { queryKeys } from '../../api/query-keys/index';
import { fetchHybridSearchPage, fetchPaletteResults, searchFilterParams } from '../../api/endpoints/search';
import { nextHybridCursorOf, searchQueryOf, toHybridSearchView, toPaletteResults } from '../../api/mappers/search';
import { isSearchPeriodInverted, isStaleSearchCursor, PALETTE_QUERY_OPTIONS } from '../../api/workflows/search';
import type { DataHooks, PaletteSearch, SearchData } from '../hook-types';
import { api } from '../source';
import {
  combine,
  FIRST_PAGE,
  NONE,
  readClock,
  subscribeClock,
  success,
  useActiveWorkspaceId,
  useDebounced,
  useHierarchyIndex,
  useTaskContext,
} from './shared';

const SEARCH_DEBOUNCE_MS = 250;

const NO_PALETTE_RESULTS: PaletteSearch = { tasks: NONE, docs: NONE, degraded: false, loading: false, error: false };

export const searchHooks: Pick<DataHooks, 'useSearch' | 'usePaletteSearch'> = {
  useSearch: (query, filters) => {
    const workspaceId = useActiveWorkspaceId();
    const { context, results } = useTaskContext();
    const { hierarchy } = useHierarchyIndex();
    const queryClient = useQueryClient();
    const { today } = useSyncExternalStore(subscribeClock, readClock, readClock);
    const text = useDebounced(searchQueryOf(query), SEARCH_DEBOUNCE_MS);
    const params = useMemo(() => searchFilterParams(filters, today), [filters, today]);
    const inverted = isSearchPeriodInverted(params);
    const queryKey = useMemo(() => queryKeys.hybridSearch(workspaceId ?? '', text, params), [workspaceId, text, params]);
    const [restarted, setRestarted] = useState(0);
    const found = useInfiniteQuery({
      queryKey,
      queryFn:
        workspaceId === null || text === '' || inverted
          ? skipToken
          : ({ pageParam, signal }) => fetchHybridSearchPage(api, workspaceId, text, pageParam, params, signal),
      initialPageParam: FIRST_PAGE,
      getNextPageParam: nextHybridCursorOf,
      placeholderData: (previous) => previous,
    });
    const { fetchNextPage } = found;
    const currentKey = useRef(queryKey);
    currentKey.current = queryKey;
    const load = useCallback(() => {
      void fetchNextPage().then((next) => {
        if (!next.isError || !isStaleSearchCursor(next.error) || currentKey.current !== queryKey) return;
        setRestarted((count) => count + 1);
        void queryClient.resetQueries({ queryKey });
      });
    }, [fetchNextPage, queryClient, queryKey]);
    const data = useMemo((): SearchData | null => {
      if (!found.data || !context || !hierarchy.data) return null;
      const view = toHybridSearchView(found.data.pages, context, hierarchy.data);
      return {
        hits: view.items,
        degraded: view.degraded,
        restarted,
        more: { hasMore: found.hasNextPage && !found.isPlaceholderData, loading: found.isFetchingNextPage, failed: found.isFetchNextPageError && !isStaleSearchCursor(found.error), load },
      };
    }, [found.data, found.hasNextPage, found.isPlaceholderData, found.isFetchingNextPage, found.isFetchNextPageError, found.error, context, hierarchy.data, restarted, load]);
    const empty = useMemo(() => success<SearchData>({ hits: NONE, degraded: false, restarted }), [restarted]);
    if (searchQueryOf(query) === '' || inverted) return empty;
    return data === null ? combine([found, ...results], () => ({ hits: NONE, degraded: false, restarted })) : success(data);
  },
  usePaletteSearch: (query) => {
    const workspaceId = useActiveWorkspaceId();
    const { context } = useTaskContext();
    const { hierarchy } = useHierarchyIndex();
    const wanted = searchQueryOf(query);
    const text = useDebounced(wanted, SEARCH_DEBOUNCE_MS);
    const found = useQuery({
      queryKey: queryKeys.search(workspaceId ?? '', { q: text, scope: 'palette-hybrid' }),
      queryFn: workspaceId === null || text === '' ? skipToken : ({ signal }) => fetchPaletteResults(api, workspaceId, text, signal),
      ...PALETTE_QUERY_OPTIONS,
    });
    const { refetch } = found;
    const retry = useCallback(() => {
      void refetch();
    }, [refetch]);
    const view = useMemo(() => (found.data && context && hierarchy.data ? toPaletteResults(found.data, context, hierarchy.data) : null), [found.data, context, hierarchy.data]);
    if (wanted === '') return NO_PALETTE_RESULTS;
    if (text === wanted && found.status === 'error') return { ...NO_PALETTE_RESULTS, error: true, retry };
    return text === wanted && found.status !== 'pending' && view !== null ? { ...view, loading: false, error: false } : { ...NO_PALETTE_RESULTS, loading: true };
  },
};
