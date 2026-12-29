import { STATUS_GROUPS, SearchTasksPage, SearchPage, SEARCH_LIMIT_DEFAULT, type SearchKind, type StatusGroup } from '@physalis/contracts';
import { addDays, type SearchPeriod, type SearchFilters } from '@physalis/ui';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';
import { toApiStatusGroup } from './hierarchy';

export interface SearchFilterParams {
  kinds: SearchKind[];
  listIds: string[];
  statusGroups: StatusGroup[];
  updatedFrom: string | null;
  updatedTo: string | null;
}

export const NO_SEARCH_FILTER_PARAMS: SearchFilterParams = { kinds: [], listIds: [], statusGroups: [], updatedFrom: null, updatedTo: null };

function startOfDay(iso: string): string {
  return new Date(`${iso}T00:00:00`).toISOString();
}

function endOfDay(iso: string): string {
  return new Date(`${iso}T23:59:59.999`).toISOString();
}

export function searchPeriodBounds(period: SearchPeriod, today: string): { from: string | null; to: string | null } {
  switch (period.kind) {
    case 'any':
      return { from: null, to: null };
    case 'today':
      return { from: startOfDay(today), to: null };
    case 'last-7-days':
      return { from: startOfDay(addDays(today, -6)), to: null };
    case 'last-30-days':
      return { from: startOfDay(addDays(today, -29)), to: null };
    case 'custom':
      return { from: period.from === null ? null : startOfDay(period.from), to: period.to === null ? null : endOfDay(period.to) };
  }
}

export function searchFilterParams(filters: SearchFilters, today: string): SearchFilterParams {
  const { from, to } = searchPeriodBounds(filters.period, today);
  return {
    kinds: filters.kind === 'all' ? [] : [filters.kind],
    listIds: [...new Set(filters.listIds)].sort(),
    statusGroups: STATUS_GROUPS.filter((group) => filters.statusGroups.some((chosen) => toApiStatusGroup(chosen) === group)),
    updatedFrom: from,
    updatedTo: to,
  };
}

export const PALETTE_SEARCH_LIMIT = 8;

export async function fetchPaletteSearch(client: ApiClient, workspaceId: string, query: string, signal?: AbortSignal): Promise<SearchTasksPage> {
  return client.read({
    path: workspacePath(workspaceId, 'search', 'tasks'),
    query: { q: query, limit: PALETTE_SEARCH_LIMIT },
    schema: SearchTasksPage,
    ...withSignal(signal),
  });
}

export async function fetchHybridSearchPage(
  client: ApiClient,
  workspaceId: string,
  query: string,
  cursor: string | null,
  filters: SearchFilterParams = NO_SEARCH_FILTER_PARAMS,
  signal?: AbortSignal,
): Promise<SearchPage> {
  return client.read({
    path: workspacePath(workspaceId, 'search'),
    query: {
      q: query,
      limit: SEARCH_LIMIT_DEFAULT,
      cursor,
      kind: filters.kinds,
      list: filters.listIds,
      statusGroup: filters.statusGroups,
      updatedFrom: filters.updatedFrom,
      updatedTo: filters.updatedTo,
    },
    schema: SearchPage,
    ...withSignal(signal),
  });
}

export async function fetchPaletteResults(client: ApiClient, workspaceId: string, query: string, signal?: AbortSignal): Promise<SearchPage> {
  return client.read({
    path: workspacePath(workspaceId, 'search'),
    query: { q: query, limit: PALETTE_SEARCH_LIMIT },
    schema: SearchPage,
    ...withSignal(signal),
  });
}
