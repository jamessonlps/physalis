import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { ApiError } from '../../api/core/errors';
import { createLiveEvents, createLiveInvalidation, type LiveEventsOptions } from '../../api/realtime/live-events';
import type { DataHooks } from '../hook-types';
import { routeWriteError } from '../query-client';
import { useMe } from './shared';

export function startLiveUpdates(queryClient: QueryClient, signedIn: boolean, overrides: Partial<LiveEventsOptions> = {}): (() => void) | undefined {
  if (!signedIn) return undefined;
  const invalidation = createLiveInvalidation(queryClient);
  const live = createLiveEvents({
    onEvent: (event) => {
      invalidation.handle(event);
    },
    onUnauthenticated: () => {
      routeWriteError(queryClient, new ApiError({ kind: 'unauthenticated', status: 401, traceId: null }));
    },
    ...overrides,
  });
  live.start();
  return () => {
    live.stop();
    invalidation.dispose();
  };
}

export const liveUpdatesHooks: Pick<DataHooks, 'useLiveUpdates'> = {
  useLiveUpdates: () => {
    const queryClient = useQueryClient();
    const signedIn = useMe().data !== undefined;
    useEffect(() => startLiveUpdates(queryClient, signedIn), [queryClient, signedIn]);
  },
};
