import { m } from '@physalis/i18n';
import { listsOfSpace, SearchScreen, toast, type SearchFilters, type SpaceNode } from '@physalis/ui';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useEffect, useMemo, useRef, useState } from 'react';

import { filterSearchOf, filtersFromSearch, knownListsOnly, searchFromFilters, type SearchFilterUrl } from '../../containers/search-filters-url';
import { useRowUpdate } from '../../containers/use-task-actions';
import { useTaskNavigation } from '../../containers/use-task-navigation';
import { screenStateOf, useClock, useHierarchy, useListOptions, useRetry, useSearch } from '../../data/hooks';
import { restartNotice } from '../../data/search-restart';

function listIdsOf(spaces: readonly SpaceNode[]): string[] {
  return spaces.flatMap((space) => listsOfSpace(space).map((list) => list.id));
}

interface SearchParams extends SearchFilterUrl {
  q?: string;
}

export const Route = createFileRoute('/_app/search')({
  validateSearch: (search: Record<string, unknown>): SearchParams => {
    const q = search['q'];
    return { ...(typeof q === 'string' && q !== '' ? { q } : {}), ...filterSearchOf(search) };
  },
  component: SearchRoute,
});

function SearchRoute() {
  const { q = '', task: openRef, type, lists: listsParam, status, period, from, to } = Route.useSearch();
  const navigate = useNavigate({ from: '/search' });
  const [draft, setDraft] = useState(q);
  const [syncedQ, setSyncedQ] = useState(q);
  const timer = useRef<number | undefined>(undefined);
  const urlFilters = useMemo(() => filtersFromSearch({ type, lists: listsParam, status, period, from, to }), [type, listsParam, status, period, from, to]);
  const hierarchy = useHierarchy();
  const waitingForLists = urlFilters.listIds.length > 0 && hierarchy.status === 'pending';
  const filters = useMemo(
    () => (hierarchy.status === 'success' ? knownListsOnly(urlFilters, listIdsOf(hierarchy.data)) : urlFilters),
    [urlFilters, hierarchy.status, hierarchy.data],
  );
  const results = useSearch(waitingForLists ? '' : draft, filters);
  const lists = useListOptions();
  const { today } = useClock();
  const { openTask } = useTaskNavigation();
  const updateTask = useRowUpdate();
  const retry = useRetry();
  const more = results.data?.more;
  const restarted = results.data?.restarted ?? 0;
  const seenRestarts = useRef(0);

  useEffect(() => {
    const next = restartNotice(seenRestarts.current, { status: results.status, restarted });
    seenRestarts.current = next.seen;
    if (next.notify) {
      toast(m.search.restartedTitle, { description: m.search.restartedDescription });
    }
  }, [results.status, restarted]);

  if (q !== syncedQ) {
    setSyncedQ(q);
    setDraft(q);
  }

  function search(value: string) {
    setDraft(value);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const next = value.trim();
      setSyncedQ(next);
      void navigate({
        search: (prev) => ({
          ...(prev.task ? { task: prev.task } : {}),
          ...(next === '' ? {} : { q: next }),
          ...filterSearchOf(prev),
        }),
        replace: true,
      });
    }, 250);
  }

  function changeFilters(next: SearchFilters) {
    void navigate({
      search: (prev) => ({
        ...(prev.task ? { task: prev.task } : {}),
        ...(prev.q ? { q: prev.q } : {}),
        ...searchFromFilters(next),
      }),
      replace: true,
    });
  }

  return (
    <SearchScreen
      query={draft}
      onQueryChange={search}
      state={waitingForLists ? 'loading' : screenStateOf(results)}
      results={results.data?.hits ?? []}
      degraded={results.data?.degraded ?? false}
      today={today}
      openTaskRef={openRef ?? null}
      onOpenTask={openTask}
      onChangeTask={updateTask}
      onRetry={retry}
      filters={filters}
      onFiltersChange={changeFilters}
      lists={lists}
      {...(more ? { hasMore: more.hasMore, loadingMore: more.loading, loadMoreError: more.failed, onLoadMore: more.load } : {})}
    />
  );
}
