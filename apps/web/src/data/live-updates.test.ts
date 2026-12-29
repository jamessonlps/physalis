import { readFileSync } from 'node:fs';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { queryKeys } from '../api/query-keys/index';
import { startLiveUpdates } from './api-areas/live-updates';
import { mockHooks } from './mock-hooks';
import { createAppQueryClient } from './query-client';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('[web:events-mock-no-stream] real time in both modes', () => {
  it('[web:events-mock-no-stream] the simulated mode’s hook is an empty function: it does not call fetch, does not open a timer, and the file does not even mention the stream’s client', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    expect(typeof mockHooks.useLiveUpdates).toBe('function');
    mockHooks.useLiveUpdates();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    const source = readFileSync(new URL('./mock-areas/live-updates.ts', import.meta.url), 'utf8');
    expect(source).not.toContain('live-events');
    expect(source).not.toContain('api-areas/live-updates');
  });

  it('[web:events-mock-no-stream] in API mode it only opens the stream with /me, and the function the effect returns closes it', async () => {
    const queryClient = new QueryClient();
    let signal: AbortSignal | null | undefined;
    const doFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      signal = init?.signal;
      return Promise.resolve(new Response(null, { status: 503 }));
    });

    expect(startLiveUpdates(queryClient, false, { fetch: doFetch })).toBeUndefined();
    await tick(10_000);
    expect(doFetch).not.toHaveBeenCalled();

    const stop = startLiveUpdates(queryClient, true, { fetch: doFetch, random: () => 0.5 });
    expect(stop).toBeTypeOf('function');
    await tick(0);
    expect(doFetch).toHaveBeenCalledTimes(1);
    expect(doFetch).toHaveBeenCalledWith('/api/events', expect.anything());

    stop?.();
    expect(signal?.aborted).toBe(true);
    await tick(300_000);
    expect(doFetch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('[web:events-mock-no-stream] the stream’s 401 leads to the expired session through the same path as a write’s error, and a notice re-reads what changed', async () => {
    const navigate = vi.fn();
    const queryClient = createAppQueryClient(navigate, () => undefined);
    queryClient.setQueryData(queryKeys.me, { user: 'someone' });
    const doFetch = vi.fn((): Promise<Response> => Promise.resolve(new Response(null, { status: 401 })));

    startLiveUpdates(queryClient, true, { fetch: doFetch });
    await tick(0);

    expect(navigate).toHaveBeenCalledExactlyOnceWith('/state/session-expired');
    await tick(300_000);
    expect(doFetch).toHaveBeenCalledTimes(1);
  });

  it('[web:events-mock-no-stream] an activity change invalidates the workspace’s queries, and a ready after a drop re-reads everything', async () => {
    const queryClient = new QueryClient();
    const workspace = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
    queryClient.setQueryData(queryKeys.hierarchy(workspace), []);
    queryClient.setQueryData(queryKeys.backup(workspace), {});
    const encoder = new TextEncoder();
    const frames = [
      `event: ready\ndata: {"v":1}\n\nevent: change\ndata: {"v":1,"ws":"${workspace}","kind":"activity","id":"00000000-0000-4000-8000-000000000001"}\n\n`,
      'event: ready\ndata: {"v":1}\n\n',
    ];
    const doFetch = vi.fn((): Promise<Response> => {
      const frame = frames.shift() ?? '';
      return Promise.resolve(new Response(new Blob([encoder.encode(frame)]).stream(), { status: 200 }));
    });

    const stop = startLiveUpdates(queryClient, true, { fetch: doFetch, random: () => 0.5 });
    await tick(0);
    expect(queryClient.getQueryState(queryKeys.hierarchy(workspace))?.isInvalidated).toBe(false);
    await tick(250);
    expect(queryClient.getQueryState(queryKeys.hierarchy(workspace))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(queryKeys.backup(workspace))?.isInvalidated).toBe(false);

    await tick(1000);
    expect(doFetch).toHaveBeenCalledTimes(2);
    expect(queryClient.getQueryState(queryKeys.backup(workspace))?.isInvalidated).toBe(true);
    stop?.();
  });
});
