import { ErrorScreen, NotFoundScreen } from '@physalis/ui';
import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, Outlet, retainSearchParams } from '@tanstack/react-router';

import { AppLayout } from '../containers/app-layout';
import { isApiError } from '../api/core/errors';
import { useClockTicker } from '../data/hooks';

export interface RootSearch {
  task?: string;
  capture?: '1';
  view?: string;
  chat?: string | undefined;
}

export interface RouterContext {
  queryClient: QueryClient;
}

export const Route = createRootRouteWithContext<RouterContext>()({
  validateSearch: (search: Record<string, unknown>): RootSearch => {
    const task = search['task'];
    const capture = search['capture'];
    const view = search['view'];
    const chat = search['chat'];
    return {
      ...(typeof task === 'string' && task.trim() !== '' ? { task: task.trim().toUpperCase() } : {}),
      ...(String(capture) === '1' ? { capture: '1' as const } : {}),
      ...(typeof view === 'string' && view.trim() !== '' ? { view: view.trim() } : {}),
      ...(typeof chat === 'string' && chat.trim() !== '' ? { chat: chat.trim() } : {}),
    };
  },
  search: { middlewares: [retainSearchParams(['chat'])] },
  component: Root,
  notFoundComponent: () => (
    <AppLayout>
      <NotFoundScreen />
    </AppLayout>
  ),
  errorComponent: ({ error, reset }) => <ErrorScreen onRetry={reset} details={errorDetails(error)} />,
});

function errorDetails(error: unknown): string | null {
  if (isApiError(error)) return error.traceId === null ? error.message : `${error.message} Trace: ${error.traceId}`;
  return error instanceof Error ? error.message : null;
}

function Root() {
  useClockTicker();
  return <Outlet />;
}
