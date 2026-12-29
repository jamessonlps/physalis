import { getCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import type { Context } from 'hono';
import { SESSION_COOKIE, type AppDeps, type AppEnv } from '../deps.ts';
import { errorResponse, UNAUTHENTICATED } from '../http/errors.ts';

const BEARER = /^Bearer (\S+)$/i;

export function sessionToken(c: Context<AppEnv>): string | undefined {
  const authorization = c.req.header('Authorization');
  if (authorization !== undefined) return BEARER.exec(authorization)?.[1];
  return getCookie(c, SESSION_COOKIE);
}

export function requireSession(deps: AppDeps) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const token = sessionToken(c);
    const user = token === undefined ? null : await deps.core.authenticate(token, deps.clock.now());
    if (token === undefined || user === null) return errorResponse(c, UNAUTHENTICATED);
    c.set('user', user);
    c.set('sessionToken', token);
    await next();
  });
}
