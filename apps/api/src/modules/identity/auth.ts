import { createRoute, type RouteHandler } from '@hono/zod-openapi';
import type { AuthSession } from '@physalis/contracts';
import type { Context } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { SESSION_COOKIE, type AppDeps, type AppEnv } from '../../platform/deps.ts';
import { recordLogin } from './metrics.ts';
import { errorResponse, INVALID_CREDENTIALS, TOO_MANY_LOGIN_ATTEMPTS } from '../../platform/http/errors.ts';
import { LoginInputSchema, MeResponseSchema } from './schemas.ts';
import { ERROR_RESPONSES, SESSION_SECURITY } from '../../platform/http/route-kit.ts';

export const loginRoute = createRoute({
  method: 'post',
  path: '/auth/login',
  tags: ['Authentication'],
  summary: 'Sign in with email and password',
  description:
    'Opens a session and delivers it in the `physalis_session` cookie (HttpOnly, SameSite=Lax). ' +
    'A wrong credential and an unknown email give the same 401 response. Five consecutive failures from the same email in 15 minutes block it for 5 minutes: ' +
    'during that time every attempt gives 429 with `Retry-After`, without checking the password and the same for an email that exists or not. A correct login resets the count.',
  request: { body: { required: true, content: { 'application/json': { schema: LoginInputSchema } } } },
  responses: {
    200: { description: 'Session opened; the cookie comes in `Set-Cookie`.', content: { 'application/json': { schema: MeResponseSchema } } },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    413: ERROR_RESPONSES.payloadTooLarge,
    415: ERROR_RESPONSES.unsupportedMediaType,
    422: ERROR_RESPONSES.validation,
    429: ERROR_RESPONSES.rateLimited,
    500: ERROR_RESPONSES.internal,
  },
});

export const logoutRoute = createRoute({
  method: 'post',
  path: '/auth/logout',
  tags: ['Authentication'],
  summary: 'End the session',
  security: SESSION_SECURITY,
  responses: {
    204: { description: 'Session revoked and cookie removed.' },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    413: ERROR_RESPONSES.payloadTooLarge,
    500: ERROR_RESPONSES.internal,
  },
});

export const meRoute = createRoute({
  method: 'get',
  path: '/me',
  tags: ['Authentication'],
  summary: 'Read the session user and their workspaces',
  security: SESSION_SECURITY,
  responses: {
    200: { description: 'The user and the workspaces they are a member of.', content: { 'application/json': { schema: MeResponseSchema } } },
    401: ERROR_RESPONSES.unauthenticated,
    500: ERROR_RESPONSES.internal,
  },
});

export function setSessionCookie(deps: AppDeps, c: Context<AppEnv>, session: AuthSession, now: Date): void {
  setCookie(c, SESSION_COOKIE, session.token, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    secure: deps.config.secureCookies,
    expires: session.expiresAt,
    maxAge: Math.floor((session.expiresAt.getTime() - now.getTime()) / 1000),
  });
}

export function loginHandler(deps: AppDeps): RouteHandler<typeof loginRoute, AppEnv> {
  return async (c) => {
    const now = deps.clock.now();
    const input = c.req.valid('json');
    const blockedFor = await deps.core.throttle.blockedFor('login', input.email, now);
    if (blockedFor !== null) {
      recordLogin('password', 'limited');
      c.header('Retry-After', String(blockedFor));
      return errorResponse(c, TOO_MANY_LOGIN_ATTEMPTS);
    }
    const result = await deps.core.login(input, now);
    if (result === null) {
      recordLogin('password', 'failed');
      if (await deps.core.throttle.fail('login', input.email, now)) deps.logger.warn({ trace_id: c.get('traceId') }, 'login blocked for too many attempts');
      return errorResponse(c, INVALID_CREDENTIALS);
    }
    await deps.core.throttle.clear('login', input.email);
    recordLogin('password', 'ok');
    setSessionCookie(deps, c, result.session, now);
    return c.json(result.me, 200);
  };
}

export function logoutHandler(deps: AppDeps): RouteHandler<typeof logoutRoute, AppEnv> {
  return async (c) => {
    await deps.core.logout(c.get('sessionToken'), deps.clock.now());
    deleteCookie(c, SESSION_COOKIE, { path: '/', secure: deps.config.secureCookies });
    return c.body(null, 204);
  };
}

export function meHandler(deps: AppDeps): RouteHandler<typeof meRoute, AppEnv> {
  return async (c) => {
    const user = c.get('user');
    return c.json({ user, workspaces: await deps.core.listWorkspaces(user.id) }, 200);
  };
}
