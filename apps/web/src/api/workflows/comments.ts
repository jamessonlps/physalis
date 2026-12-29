import type { RefOption } from '@physalis/ui';
import { ListTasksOutput } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { fetchListPage, type ListTasksParams } from '../endpoints/list-page';
import { fetchPaletteSearch } from '../endpoints/search';
import { toRefOption } from '../mappers/comments';

export const REF_OPTIONS_PAGES = 3;

export const REF_OPTIONS_PAGE_SIZE = 100;

export const REF_OPTIONS_MAX = REF_OPTIONS_PAGES * REF_OPTIONS_PAGE_SIZE;

const REF_OPTIONS_PARAMS: ListTasksParams = {
  sort: 'manual',
  priority: [],
  type: [],
  tag: [],
  showClosed: true,
  q: null,
  filter: null,
  today: null,
  limit: REF_OPTIONS_PAGE_SIZE,
};

export async function fetchRefOptions(client: ApiClient, workspaceId: string, listId: string, signal?: AbortSignal): Promise<RefOption[]> {
  const options: RefOption[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < REF_OPTIONS_PAGES; page += 1) {
    const output: ListTasksOutput = await fetchListPage(client, workspaceId, listId, REF_OPTIONS_PARAMS, cursor, signal);
    options.push(...output.items.map(toRefOption));
    cursor = output.nextCursor;
    if (cursor === null) break;
  }
  return options;
}

export async function fetchRefSearch(client: ApiClient, workspaceId: string, query: string, signal?: AbortSignal): Promise<RefOption[]> {
  const page = await fetchPaletteSearch(client, workspaceId, query, signal);
  return page.items.map(toRefOption);
}

export function mergeRefOptions(fromList: readonly RefOption[], fromSearch: readonly RefOption[]): RefOption[] {
  const seen = new Set<string>();
  const merged: RefOption[] = [];
  for (const option of [...fromList, ...fromSearch]) {
    if (seen.has(option.ref)) continue;
    seen.add(option.ref);
    merged.push(option);
  }
  return merged;
}
