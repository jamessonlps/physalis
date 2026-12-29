import { METRIC_NAMES, meter } from '@physalis/telemetry';
import { createMiddleware } from 'hono/factory';
import type { Clock, McpEnv } from './deps.ts';
import { httpError } from './http-errors.ts';

const WINDOW_MS = 60_000;

interface Window {
  readonly startedAt: number;
  count: number;
}

export function createRateLimiter(limitPerMinute: number, clock: Clock) {
  const windows = new Map<string, Window>();
  return {
    take(key: string): number | null {
      const now = clock.now().getTime();
      const window = windows.get(key);
      if (window === undefined || now - window.startedAt >= WINDOW_MS) {
        windows.set(key, { startedAt: now, count: 1 });
        return null;
      }
      if (window.count >= limitPerMinute) return Math.ceil((window.startedAt + WINDOW_MS - now) / 1000);
      window.count += 1;
      return null;
    },
  };
}

export function tokenRateLimit(limitPerMinute: number, clock: Clock) {
  const limiter = createRateLimiter(limitPerMinute, clock);
  return createMiddleware<McpEnv>(async (c, next) => {
    const retryAfter = limiter.take(c.get('auth').connectionId);
    if (retryAfter !== null) {
      meter().add(METRIC_NAMES.mcpRateLimited, 1);
      return httpError(c, 429, 'rate_limited', 'Too many requests for this token. Try again shortly.', {
        'Retry-After': String(retryAfter),
      });
    }
    await next();
    return undefined;
  });
}
