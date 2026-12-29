export const PLANS_POLL_MS = 60_000;

export const PLANS_POLL = {
  refetchInterval: PLANS_POLL_MS,
  refetchIntervalInBackground: false,
  refetchOnWindowFocus: true,
} as const;

export const PENDING_PLANS_POLL = { ...PLANS_POLL, meta: { routeOnError: false } } as const;
