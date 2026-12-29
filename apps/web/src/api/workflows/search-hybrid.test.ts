import { it, expect, describe } from 'vitest';

import { createAppQueryClient } from '../../data/query-client';
import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { fetchHybridSearchPage, fetchPaletteResults } from '../endpoints/search';
import { isStaleSearchCursor, PALETTE_QUERY_OPTIONS } from './search';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

describe('[web-api:search-web-stale-cursor] the cursor that no longer applies', () => {
  const refused = (code: string, path: string[] = ['cursor']) =>
    createApiClient({
      fetch: () =>
        Promise.resolve(new Response(JSON.stringify({ error: { code: 'validation', message: 'x', traceId: '4bf92f3577b34da6a3ce929d0e0e4736', details: { issues: [{ path, code }] } } }), { status: 422 })),
    });
  const caught = (code: string, path?: string[]) => fetchHybridSearchPage(refused(code, path), WS, 'home', 'c1').catch((error: unknown) => error);

  it('[web-api:search-web-stale-cursor] only cursor_stale in the cursor field is an old cursor', async () => {
    expect(isStaleSearchCursor(await caught('cursor_stale'))).toBe(true);
    expect(isStaleSearchCursor(await caught('cursor_query_mismatch'))).toBe(false);
    expect(isStaleSearchCursor(await caught('invalid_cursor'))).toBe(false);
    expect(isStaleSearchCursor(await caught('cursor_stale', ['q']))).toBe(false);
    expect(isStaleSearchCursor(await caught('cursor_stale', ['cursor', 'x']))).toBe(false);
  });

  it('[web-api:search-web-stale-cursor] network errors, errors that are not from the API and loose values give false', async () => {
    const offline = await fetchHybridSearchPage(createApiClient({ fetch: () => Promise.reject(new TypeError('failed')) }), WS, 'home', 'c1').catch((error: unknown) => error);

    expect(offline).toBeInstanceOf(ApiError);
    expect(isStaleSearchCursor(offline)).toBe(false);
    expect(isStaleSearchCursor(new Error('cursor_stale'))).toBe(false);
    expect(isStaleSearchCursor(null)).toBe(false);
    expect(isStaleSearchCursor('cursor_stale')).toBe(false);
    expect(isStaleSearchCursor(new ApiError({ kind: 'validation', status: 422, traceId: null }))).toBe(false);
  });
});

describe('[web-api:search-web-palette] the palette search', () => {

  it('[web-api:search-web-palette] the same options as today’s palette: no new attempt, and only the 401 leaves the screen', async () => {
    let calls = 0;
    const api = createApiClient({
      fetch: () => {
        calls += 1;
        return Promise.resolve(new Response(JSON.stringify({ error: { code: 'x', message: 'x', traceId: 'a'.repeat(32) } }), { status: 503 }));
      },
    });
    const client = createAppQueryClient(() => undefined, () => undefined);
    const outcome = await client.query({ queryKey: ['palette'], queryFn: () => fetchPaletteResults(api, WS, 'home'), ...PALETTE_QUERY_OPTIONS }).catch((error: unknown) => error);
    client.clear();

    expect(PALETTE_QUERY_OPTIONS).toEqual({ retry: false, meta: { routeOnError: 'unauthenticated-only' } });
    expect(outcome).toMatchObject({ kind: 'unavailable' });
    expect(calls).toBe(1);
  });
});
