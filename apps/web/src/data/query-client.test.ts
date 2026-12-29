import { describe, expect, it } from 'vitest';

import { ApiError } from '../api/core/errors';
import { queryKeys } from '../api/query-keys/index';
import { UNREAD_COUNT_POLL } from '../api/workflows/notifications';
import { createAppQueryClient } from './query-client';

const unauthenticated = () => new ApiError({ kind: 'unauthenticated', status: 401, traceId: null });
const unavailable = () => new ApiError({ kind: 'unavailable', status: 503, traceId: null });

async function failWith(failure: ApiError, meta: Record<string, unknown> | undefined) {
  const navigated: string[] = [];
  const client = createAppQueryClient((route) => {
    navigated.push(route);
  }, () => undefined);
  client.setQueryData(queryKeys.me, { id: 'me' });
  client.setQueryData(['other-query'], 'data');
  await client
    .query({
      queryKey: ['query-that-fails'],
      queryFn: () => Promise.reject(failure),
      retry: false,
      ...(meta === undefined ? {} : { meta }),
    })
    .catch(() => undefined);
  const cached = { me: client.getQueryData(queryKeys.me), other: client.getQueryData(['other-query']) };
  client.clear();
  return { navigated, cached };
}

describe('[web:query-client-meta] the routeOnError meta decides whether the query’s error navigates', () => {
  it('[web:query-client-meta] the 401 of a query with routeOnError false does not navigate or clear the cache', async () => {
    const { navigated, cached } = await failWith(unauthenticated(), { routeOnError: false });

    expect(navigated).toEqual([]);
    expect(cached).toEqual({ me: { id: 'me' }, other: 'data' });
  });

  it('[web:query-client-meta] the 401 of the palette (unauthenticated-only) leads to the expired session and clears the cache; its network and 5xx do not navigate', async () => {
    const expired = await failWith(unauthenticated(), { routeOnError: 'unauthenticated-only' });
    const down = await failWith(unavailable(), { routeOnError: 'unauthenticated-only' });

    expect(expired.navigated).toEqual(['/state/session-expired']);
    expect(expired.cached).toEqual({ me: undefined, other: undefined });
    expect(down.navigated).toEqual([]);
    expect(down.cached).toEqual({ me: { id: 'me' }, other: 'data' });
  });

  it('[web:query-client-meta] with no meta, the 401 leads to the expired session and the 5xx to the server unavailable, and that one does not clear the cache', async () => {
    const expired = await failWith(unauthenticated(), undefined);
    const down = await failWith(unavailable(), undefined);

    expect(expired.navigated).toEqual(['/state/session-expired']);
    expect(expired.cached).toEqual({ me: undefined, other: undefined });
    expect(down.navigated).toEqual(['/state/server-unavailable']);
    expect(down.cached).toEqual({ me: { id: 'me' }, other: 'data' });
  });

  it('[web:query-client-meta] the write (mutation) keeps the usual rule, and the bell’s poll keeps not navigating', async () => {
    const navigated: string[] = [];
    const client = createAppQueryClient((route) => {
      navigated.push(route);
    }, () => undefined);
    client.setQueryData(queryKeys.me, { id: 'me' });

    await client
      .getMutationCache()
      .build(client, { mutationFn: () => Promise.reject(unauthenticated()) })
      .execute(undefined)
      .catch(() => undefined);

    expect(navigated).toEqual(['/state/session-expired']);
    expect(UNREAD_COUNT_POLL.meta).toEqual({ routeOnError: false });
    client.clear();
  });
});

function watched(options: { readonly session: boolean }) {
  const navigated: string[] = [];
  const lost: { sessionInCache: boolean; otherInCache: boolean }[] = [];
  const client = createAppQueryClient(
    (route) => {
      navigated.push(route);
    },
    () => {
      lost.push({ sessionInCache: client.getQueryData(queryKeys.me) !== undefined, otherInCache: client.getQueryData(['other-query']) !== undefined });
    },
  );
  if (options.session) client.setQueryData(queryKeys.me, { id: 'me' });
  client.setQueryData(['other-query'], 'data');
  const query = (failure: ApiError, meta?: Record<string, unknown>) =>
    client.query({ queryKey: ['query-that-fails'], queryFn: () => Promise.reject(failure), retry: false, ...(meta === undefined ? {} : { meta }) }).catch(() => undefined);
  const write = (failure: ApiError) =>
    client
      .getMutationCache()
      .build(client, { mutationFn: () => Promise.reject(failure) })
      .execute(undefined)
      .catch(() => undefined);
  return { client, navigated, lost, query, write };
}

describe('[web:lost-session-resets-chat] the session’s 401 resets the chat state before the cache is cleared', () => {
  it('[web:lost-session-resets-chat] the 401 of a query with a known session calls onSessionLost once, with the cache still full', async () => {
    const { client, navigated, lost, query } = watched({ session: true });
    await query(unauthenticated());

    expect(navigated).toEqual(['/state/session-expired']);
    expect(lost).toEqual([{ sessionInCache: true, otherInCache: true }]);
    expect(client.getQueryData(queryKeys.me)).toBeUndefined();
    client.clear();
  });

  it('[web:lost-session-resets-chat] the 401 with no session (goes to "Sign in") and the palette’s 401 each call onSessionLost once', async () => {
    const anonymous = watched({ session: false });
    await anonymous.query(unauthenticated());
    const palette = watched({ session: true });
    await palette.query(unauthenticated(), { routeOnError: 'unauthenticated-only' });

    expect(anonymous.navigated).toEqual(['/sign-in']);
    expect(anonymous.lost).toEqual([{ sessionInCache: false, otherInCache: true }]);
    expect(palette.navigated).toEqual(['/state/session-expired']);
    expect(palette.lost).toEqual([{ sessionInCache: true, otherInCache: true }]);
    anonymous.client.clear();
    palette.client.clear();
  });

  it('[web:lost-session-resets-chat] the 401 of a write calls onSessionLost once, before the cache is cleared', async () => {
    const { client, navigated, lost, write } = watched({ session: true });
    await write(unauthenticated());

    expect(navigated).toEqual(['/state/session-expired']);
    expect(lost).toEqual([{ sessionInCache: true, otherInCache: true }]);
    expect(client.getQueryData(['other-query'])).toBeUndefined();
    client.clear();
  });

  it('[web:lost-session-resets-chat] server unavailable (query and write) and the 401 with routeOnError false do not call onSessionLost', async () => {
    const { client, navigated, lost, query, write } = watched({ session: true });
    await query(unavailable());
    await write(unavailable());
    await query(unauthenticated(), { routeOnError: false });

    expect(navigated).toEqual(['/state/server-unavailable', '/state/server-unavailable']);
    expect(lost).toEqual([]);
    expect(client.getQueryData(queryKeys.me)).toEqual({ id: 'me' });
    client.clear();
  });
});
