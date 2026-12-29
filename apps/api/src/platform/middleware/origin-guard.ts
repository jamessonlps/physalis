import { createMiddleware } from 'hono/factory';
import type { AppConfig, AppEnv } from '../deps.ts';
import { errorResponse, ORIGIN_NOT_ALLOWED } from '../http/errors.ts';

const STATE_CHANGING_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function originGuard(config: AppConfig) {
  return createMiddleware<AppEnv>(async (c, next) => {
    if (STATE_CHANGING_METHODS.has(c.req.method)) {
      const origin = c.req.header('Origin');
      const bearer = /^Bearer /i.test(c.req.header('Authorization') ?? '');
      const allowed = origin === undefined ? bearer : config.allowedOrigins.includes(origin);
      if (!allowed) return errorResponse(c, ORIGIN_NOT_ALLOWED);
    }
    await next();
  });
}
