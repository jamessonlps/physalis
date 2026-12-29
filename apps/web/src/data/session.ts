import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { redirect } from '@tanstack/react-router';

import { fetchFirstAccessOpen } from '../api/endpoints/account';
import { fetchAuthProviders } from '../api/endpoints/google';
import { setClockTimeZone } from '../api/core/clock';
import { routeForError, safeReturnPath } from '../api/core/routing';
import { syncLocale } from '../api/workflows/locale';
import { queryKeys } from '../api/query-keys/index';
import { fetchMe } from '../api/endpoints/session';
import { api, DATA_MODE, requireInScope } from './source';

export const meQuery = queryOptions({
  queryKey: queryKeys.me,
  queryFn: async ({ signal }) => {
    const me = await fetchMe(api, signal);
    setClockTimeZone(me.user.timezone);
    return me;
  },
  staleTime: Number.POSITIVE_INFINITY,
  meta: { routeOnError: false },
});

export async function requireSession(queryClient: QueryClient, location: { pathname: string; href: string }) {
  if (DATA_MODE === 'api') {
    try {
      const me = await queryClient.query(meQuery);
      syncLocale(me.user.locale);
    } catch (error) {
      const route = routeForError(error, { known: false });
      const back = safeReturnPath(location.href);
      const search = back === null ? {} : { from: back };
      if (route === '/sign-in') redirect({ to: '/sign-in', search, throw: true });
      if (route === '/state/server-unavailable') redirect({ to: '/state/server-unavailable', search, throw: true });
      throw error;
    }
  }
  requireInScope(location.pathname);
}

export const firstAccessQuery = queryOptions({
  queryKey: queryKeys.firstAccess,
  queryFn: ({ signal }) => fetchFirstAccessOpen(api, signal),
  staleTime: 0,
  meta: { routeOnError: false },
});

export const authProvidersQuery = queryOptions({
  queryKey: queryKeys.authProviders,
  queryFn: ({ signal }) => fetchAuthProviders(api, signal),
  staleTime: 0,
  meta: { routeOnError: false },
});

export async function requireFirstAccessOpen(queryClient: QueryClient, pathname: string) {
  requireInScope(pathname);
  if (DATA_MODE !== 'api') return;
  const open = await queryClient.query(firstAccessQuery).catch(() => false);
  if (!open) redirect({ to: '/sign-in', throw: true });
}
