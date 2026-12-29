import { createHash } from 'node:crypto';

export const THROTTLE_SCOPES = ['login', 'password_change', 'bootstrap'] as const;
export type ThrottleScope = (typeof THROTTLE_SCOPES)[number];

export const THROTTLE_MAX_FAILURES = 5;
export const THROTTLE_WINDOW_MS = 15 * 60_000;
export const THROTTLE_BLOCK_MS = 5 * 60_000;
export const THROTTLE_STALE_MS = 24 * 60 * 60_000;
export const BOOTSTRAP_THROTTLE_KEY = 'bootstrap';

export interface ThrottleState {
  readonly failures: number;
  readonly windowStart: Date;
  readonly blockedUntil: Date | null;
}

export function throttleExpired(state: ThrottleState, now: Date): boolean {
  if (state.blockedUntil === null) return now.getTime() - state.windowStart.getTime() >= THROTTLE_WINDOW_MS;
  return state.blockedUntil.getTime() <= now.getTime();
}

export function blockedSeconds(state: ThrottleState | null, now: Date): number | null {
  const until = state?.blockedUntil ?? null;
  if (until === null || until.getTime() <= now.getTime()) return null;
  return Math.ceil((until.getTime() - now.getTime()) / 1000);
}

export function registerFailure(previous: ThrottleState | null, now: Date): { state: ThrottleState; blocked: boolean } {
  const current = previous === null || throttleExpired(previous, now) ? null : previous;
  const failures = (current?.failures ?? 0) + 1;
  const blocked = failures >= THROTTLE_MAX_FAILURES;
  return {
    state: {
      failures,
      windowStart: current?.windowStart ?? now,
      blockedUntil: blocked ? new Date(now.getTime() + THROTTLE_BLOCK_MS) : null,
    },
    blocked,
  };
}

export function throttleKeyHash(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

export interface AuthThrottle {
  blockedFor(scope: ThrottleScope, key: string, now: Date): Promise<number | null>;
  fail(scope: ThrottleScope, key: string, now: Date): Promise<boolean>;
  clear(scope: ThrottleScope, key: string): Promise<void>;
}
