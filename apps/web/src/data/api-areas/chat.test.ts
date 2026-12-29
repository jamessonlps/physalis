import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { queryKeys } from '../../api/query-keys/index';
import { chatActionsFor } from './chat';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CONV = '019a0000-0000-7000-8000-000000000c01';
const MESSAGE = '019a0000-0000-7000-8000-000000000c03';
const OWNER = `ana:${WS}`;
const AT = '2026-11-19T12:00:00.000Z';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const problem = () => json(500, { error: { code: 'internal', message: 'failed', traceId: '4bf92f3577b34da6a3ce929d0e0e4736' } });

function serverFor(broken: boolean) {
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    if (broken) return Promise.resolve(problem());
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (init?.method === 'PATCH') return Promise.resolve(json(200, { id: CONV, title: 'New name', updatedAt: AT, preview: '' }));
    if (init?.method === 'DELETE') return Promise.resolve(json(200, url.endsWith('/rating') ? { messageId: MESSAGE, feedback: null } : { id: CONV }));
    return Promise.resolve(json(200, { messageId: MESSAGE, feedback: { rating: 'down', reason: 'outdated', note: null } }));
  });
}

function setup() {
  const queryClient = new QueryClient();
  const invalidated = vi.spyOn(queryClient, 'invalidateQueries');
  const goldenInvalidations = () => invalidated.mock.calls.filter(([filters]) => JSON.stringify(filters?.queryKey) === JSON.stringify(queryKeys.goldenReview(WS))).length;
  return { actions: chatActionsFor(queryClient, WS, OWNER), goldenInvalidations };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('[web:golden-queue-live] the chat panel warns the golden set queue', () => {
  it('[web:golden-queue-live] rating, changing the reason, removing the rating, renaming and deleting the conversation invalidate the queue when they succeed', async () => {
    serverFor(false);
    const { actions, goldenInvalidations } = setup();
    expect(await actions.rate(CONV, MESSAGE, { rating: 'down', reason: 'outdated' })).toEqual({ ok: true });
    expect(goldenInvalidations()).toBe(1);
    expect(await actions.rate(CONV, MESSAGE, null)).toEqual({ ok: true });
    expect(goldenInvalidations()).toBe(2);
    expect(await actions.rename(CONV, 'New name')).toEqual({ ok: true });
    expect(goldenInvalidations()).toBe(3);
    expect(await actions.remove(CONV)).toEqual({ ok: true });
    expect(goldenInvalidations()).toBe(4);
  });

  it('[web:golden-queue-live] when the action fails, the queue is not re-read', async () => {
    serverFor(true);
    const { actions, goldenInvalidations } = setup();
    expect(await actions.rate(CONV, MESSAGE, { rating: 'down', reason: 'outdated' })).toMatchObject({ ok: false });
    expect(await actions.rename(CONV, 'New name')).toMatchObject({ ok: false });
    expect(await actions.remove(CONV)).toMatchObject({ ok: false });
    expect(goldenInvalidations()).toBe(0);
  });
});
