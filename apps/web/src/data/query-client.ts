import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';

import { shouldRetryQuery } from '../api/core/errors';
import { queryKeys } from '../api/query-keys/index';
import { routeForError, routeForQueryError, type ErrorRoute } from '../api/core/routing';
import { docSessions } from './doc-sessions';

const writeErrorHandlers = new WeakMap<QueryClient, (error: unknown) => void>();

export function routeWriteError(client: QueryClient, error: unknown) {
  writeErrorHandlers.get(client)?.(error);
}

export function createAppQueryClient(navigate: (route: ErrorRoute) => void, onSessionLost: () => void): QueryClient {
  const session = () => ({ known: client.getQueryData(queryKeys.me) !== undefined });

  function leave(route: ErrorRoute | null) {
    if (route === null) return;
    if (route !== '/state/server-unavailable') {
      docSessions.closeAll();
      onSessionLost();
      client.removeQueries();
    }
    navigate(route);
  }

  function onWriteError(error: unknown) {
    leave(routeForError(error, session()));
  }

  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({
      onError: (error, query) => {
        leave(routeForQueryError(error, session(), query.meta));
      },
    }),
    mutationCache: new MutationCache({ onError: onWriteError }),
    defaultOptions: {
      queries: { retry: shouldRetryQuery },
      mutations: { retry: false },
    },
  });
  writeErrorHandlers.set(client, onWriteError);
  return client;
}
