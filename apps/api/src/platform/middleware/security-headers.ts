import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../deps.ts';

export function securityHeaders() {
  return createMiddleware<AppEnv>(async (c, next) => {
    await next();
    c.res.headers.set('X-Content-Type-Options', 'nosniff');
    if (!c.res.headers.has('Cache-Control')) c.res.headers.set('Cache-Control', 'no-store');
  });
}
