import { isCompleteCondition, type ListViewOptions, type FilterGroup } from '@physalis/ui';
import { SEARCH_QUERY_MAX_LENGTH, ListTasksOutput } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';

export const LIST_PAGE_SIZE = 50;

export type ListTasksParams = {
  sort: ListViewOptions['sort'];
  priority: string[];
  type: string[];
  tag: string[];
  showClosed: boolean;
  q: string | null;
  filter: string | null;
  today: string | null;
  limit: number;
};

export function pruneFilter(group: FilterGroup): FilterGroup | null {
  const children = group.children.flatMap((child): FilterGroup['children'] => {
    if (child.kind === 'condition') return isCompleteCondition(child) ? [child] : [];
    const inner = pruneFilter(child);
    return inner === null ? [] : [inner];
  });
  return children.length === 0 ? null : { ...group, children };
}

function usesOverdue(group: FilterGroup): boolean {
  return group.children.some((child) => (child.kind === 'condition' ? child.operator === 'overdue' : usesOverdue(child)));
}

export function listTasksParams(view: ListViewOptions, limit = LIST_PAGE_SIZE, today: string | null = null): ListTasksParams {
  const query = view.query.trim().slice(0, SEARCH_QUERY_MAX_LENGTH);
  const filter = view.filter === null ? null : pruneFilter(view.filter);
  return {
    sort: view.sort,
    priority: [...view.priorities],
    type: [...view.types],
    tag: [...view.tagIds],
    showClosed: view.showClosed,
    q: query === '' ? null : query,
    filter: filter === null ? null : JSON.stringify(filter),
    today: filter !== null && usesOverdue(filter) ? today : null,
    limit,
  };
}

export async function fetchListPage(
  client: ApiClient,
  workspaceId: string,
  listId: string,
  params: ListTasksParams,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<ListTasksOutput> {
  return client.read({
    path: workspacePath(workspaceId, 'lists', listId, 'tasks'),
    query: { ...params, cursor },
    schema: ListTasksOutput,
    ...withSignal(signal),
  });
}
