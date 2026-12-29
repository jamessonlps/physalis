import { it, expect, describe } from 'vitest';
import { NO_SEARCH_FILTERS } from '@physalis/ui';

import { createAppQueryClient } from '../../data/query-client';
import { createApiClient } from '../core/client';
import { searchFilterParams, NO_SEARCH_FILTER_PARAMS, fetchPaletteSearch } from '../endpoints/search';
import { PALETTE_QUERY_OPTIONS, isSearchPeriodInverted } from './search';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

describe('[web-api:palette-no-retry] the palette shows the error right away and only the 401 takes the person out', () => {
  async function paletteFailing(status: number) {
    let calls = 0;
    const api = createApiClient({
      fetch: () => {
        calls += 1;
        return Promise.resolve(new Response(JSON.stringify({ error: { code: 'x', message: 'x', traceId: 'a'.repeat(32) } }), { status }));
      },
    });
    const navigated: string[] = [];
    const client = createAppQueryClient((route) => {
      navigated.push(route);
    }, () => undefined);
    const outcome = await client
      .query({ queryKey: ['palette'], queryFn: () => fetchPaletteSearch(api, WS, 'home'), ...PALETTE_QUERY_OPTIONS })
      .catch((error: unknown) => error);
    client.clear();
    return { calls, navigated, outcome };
  }

  it('[web-api:palette-no-retry] the options do not retry, and only the 401 leaves the screen', () => {
    expect(PALETTE_QUERY_OPTIONS).toEqual({ retry: false, meta: { routeOnError: 'unauthenticated-only' } });
  });

  it('[web-api:palette-no-retry] with the API down (503), the query asks once only, fails and does not take the person to another screen', async () => {
    const { calls, navigated, outcome } = await paletteFailing(503);

    expect(outcome).toMatchObject({ kind: 'unavailable' });
    expect(calls).toBe(1);
    expect(navigated).toEqual([]);
  });

  it('[web-api:palette-no-retry] the palette 401 takes the person to the sign-in screen (without a known session), also without a new attempt', async () => {
    const { calls, navigated } = await paletteFailing(401);

    expect(calls).toBe(1);
    expect(navigated).toEqual(['/sign-in']);
  });
});

describe('[web-api:search-filters] the "Search" filters in the API', () => {

  it('[web-api:search-filters] a custom period with the start after the end is recognized as inverted, and a single day is not', () => {
    const custom = (from: string | null, to: string | null) => searchFilterParams({ ...NO_SEARCH_FILTERS, period: { kind: 'custom', from, to } }, '2026-11-10');

    expect(isSearchPeriodInverted(custom('2026-11-05', '2026-11-03'))).toBe(true);
    expect(isSearchPeriodInverted(custom('2026-11-03', '2026-11-03'))).toBe(false);
    expect(isSearchPeriodInverted(custom('2026-11-03', '2026-11-05'))).toBe(false);
    expect(isSearchPeriodInverted(custom('2026-11-05', null))).toBe(false);
    expect(isSearchPeriodInverted(custom(null, '2026-11-05'))).toBe(false);
    expect(isSearchPeriodInverted(NO_SEARCH_FILTER_PARAMS)).toBe(false);
  });
});
