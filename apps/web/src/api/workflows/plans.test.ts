import { it, expect, describe } from 'vitest';

import { PLANS_POLL, PENDING_PLANS_POLL } from './plans';

describe('[web-api:plans-pending-count] the pending count of the sidebar', () => {

  it('[web-api:plans-pending-count] the rereads are every 60 s with the window in view and when focus returns; only the count’s does not take the person to the unavailable-server screen', () => {
    expect(PLANS_POLL).toEqual({ refetchInterval: 60_000, refetchIntervalInBackground: false, refetchOnWindowFocus: true });
    expect(PENDING_PLANS_POLL).toEqual({ ...PLANS_POLL, meta: { routeOnError: false } });
    expect('meta' in PLANS_POLL).toBe(false);
  });
});
