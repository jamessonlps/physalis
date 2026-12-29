import { createMiddleware } from 'hono/factory';
import type { McpEnv } from './deps.ts';
import { httpError } from './http-errors.ts';

const LOCAL_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost']);

export function hostAndOriginGuard(allowedOrigins: readonly string[]) {
  return createMiddleware<McpEnv>(async (c, next) => {
    if (!LOCAL_HOSTS.has(new URL(c.req.url).hostname)) {
      return httpError(c, 403, 'forbidden', 'Host not allowed.');
    }
    const origin = c.req.header('Origin');
    if (origin !== undefined && !allowedOrigins.includes(origin)) {
      return httpError(c, 403, 'forbidden', 'Origin not allowed.');
    }
    await next();
    return undefined;
  });
}
