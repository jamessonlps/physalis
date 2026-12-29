import type { ListGroupBy } from '@physalis/ui';

export function listNeedsAllPages(groupBy: ListGroupBy): boolean {
  return groupBy !== 'status';
}

export function listCanReorder(groupBy: ListGroupBy): boolean {
  return groupBy === 'status';
}
