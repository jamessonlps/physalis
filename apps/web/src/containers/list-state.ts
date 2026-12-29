import type { ListScreenState } from '@physalis/ui';

import type { ListInfo, QueryResult } from '../data/hooks';

export function listScreenState(list: QueryResult<ListInfo | null>, tasks: QueryResult<unknown>): ListScreenState {
  if (list.status === 'error' || tasks.status === 'error') return 'error';
  if (list.status === 'pending') return 'loading';
  if (list.data === null) return 'not-found';
  if (tasks.status === 'pending') return 'loading';
  return 'ready';
}
