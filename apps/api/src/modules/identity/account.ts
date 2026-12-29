import { createRoute, type RouteHandler } from '@hono/zod-openapi';
import { ChangePasswordInput, ChangePasswordResponse, FirstAccessInput, FirstAccessStatus, UpdateProfileInput } from '@physalis/contracts';
import { BOOTSTRAP_THROTTLE_KEY, DomainFailure, type ThrottleScope } from '@physalis/core';
import type { Context } from 'hono';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { errorResponse, FIRST_ACCESS_DONE, TOO_MANY_FIRST_ACCESS_ATTEMPTS, TOO_MANY_PASSWORD_ATTEMPTS } from '../../platform/http/errors.ts';
import { setSessionCookie } from './auth.ts';
import { MeResponseSchema } from './schemas.ts';
import { ERROR_RESPONSES, SESSION_SECURITY } from '../../platform/http/route-kit.ts';

export const ChangePasswordInputSchema = ChangePasswordInput.extend({}).openapi('ChangePasswordInput');
export const ChangePasswordResponseSchema = ChangePasswordResponse.extend({}).openapi('ChangePasswordResponse');
export const UpdateProfileInputSchema = UpdateProfileInput.extend({}).openapi('UpdateProfileInput');
export const FirstAccessInputSchema = FirstAccessInput.extend({}).openapi('FirstAccessInput');
export const FirstAccessStatusSchema = FirstAccessStatus.extend({}).openapi('FirstAccessStatus');

export const changePasswordRoute = createRoute({
  method: 'post',
  path: '/auth/password',
  tags: ['Authentication'],
  summary: 'Change the password of the person',
  description:
    'Checks the current password and stores the new one (12 to 1024 characters). The session of the request continues; the other sessions drop, the MCP tokens the person created are revoked ' +
    'and the open agent sessions they authorized end. A wrong current password is 422 `invalid_current_password` on `currentPassword` (never 401) and counts toward the limit: ' +
    'five errors in 15 minutes block the change for 5 minutes (429 with `Retry-After`, without checking the password). A new password equal to the current one is 422 `same_password` and does not count.',
  security: SESSION_SECURITY,
  request: { body: { required: true, content: { 'application/json': { schema: ChangePasswordInputSchema } } } },
  responses: {
    200: { description: 'Password changed; the body brings how many credentials were ended.', content: { 'application/json': { schema: ChangePasswordResponseSchema } } },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    413: ERROR_RESPONSES.payloadTooLarge,
    415: ERROR_RESPONSES.unsupportedMediaType,
    422: ERROR_RESPONSES.validation,
    429: ERROR_RESPONSES.rateLimited,
    500: ERROR_RESPONSES.internal,
  },
});

export const updateProfileRoute = createRoute({
  method: 'patch',
  path: '/me',
  tags: ['Authentication'],
  summary: 'Change the name, email, time zone and language of the person',
  description:
    'Only the fields sent change; a body with no name, email, time zone or language is 422 `empty_patch`. The name applies in all the workspaces of the person. ' +
    'Changing the email requires `currentPassword` (absent: 422 `current_password_required`; wrong: 422 `invalid_current_password`, with the same limit as the password change), ' +
    'and an email that belongs to another account is 422 `email_taken`. A time zone outside the IANA list is 422 on `timezone`, and a language other than `en` or `pt-BR` is 422 on `locale`. Sessions continue. Answers the updated /me.',
  security: SESSION_SECURITY,
  request: { body: { required: true, content: { 'application/json': { schema: UpdateProfileInputSchema } } } },
  responses: {
    200: { description: 'The user and the workspaces, with the change applied.', content: { 'application/json': { schema: MeResponseSchema } } },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    413: ERROR_RESPONSES.payloadTooLarge,
    415: ERROR_RESPONSES.unsupportedMediaType,
    422: ERROR_RESPONSES.validation,
    429: ERROR_RESPONSES.rateLimited,
    500: ERROR_RESPONSES.internal,
  },
});

export const firstAccessStatusRoute = createRoute({
  method: 'get',
  path: '/auth/first-access',
  tags: ['Authentication'],
  summary: 'Say whether the first access is open',
  description: 'Public. Open only while no user exists; after the first one (through the screen or the CLI), closed forever.',
  responses: {
    200: { description: '`open` is true only with no user at all.', content: { 'application/json': { schema: FirstAccessStatusSchema } } },
    500: ERROR_RESPONSES.internal,
  },
});

export const firstAccessRoute = createRoute({
  method: 'post',
  path: '/auth/first-access',
  tags: ['Authentication'],
  summary: 'Create the first account and sign in',
  description:
    'Public, only while no user exists (never an open sign-up). Creates the user with the time zone and the language (`en` when absent), the workspace and the actor of the person, opens the session and delivers it in the cookie, like the login. ' +
    'There is already a user: 404 `not_found`, creating nothing, and the request counts toward the limit (five in 15 minutes block for 5 minutes: 429 with `Retry-After`). ' +
    'An invalid request (422) does not count. An origin outside the list, or without `Origin`, is 403.',
  request: { body: { required: true, content: { 'application/json': { schema: FirstAccessInputSchema } } } },
  responses: {
    201: { description: 'Account created and session opened; the cookie comes in `Set-Cookie`.', content: { 'application/json': { schema: MeResponseSchema } } },
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    413: ERROR_RESPONSES.payloadTooLarge,
    415: ERROR_RESPONSES.unsupportedMediaType,
    422: ERROR_RESPONSES.validation,
    429: ERROR_RESPONSES.rateLimited,
    500: ERROR_RESPONSES.internal,
  },
});

function isWrongCurrentPassword(error: unknown): boolean {
  return (
    error instanceof DomainFailure &&
    error.error.kind === 'validation' &&
    error.error.issues.some((issue) => issue.code === 'invalid_current_password')
  );
}

async function countWrongPassword(deps: AppDeps, c: Context<AppEnv>, error: unknown, now: Date): Promise<void> {
  if (!isWrongCurrentPassword(error)) return;
  if (await deps.core.throttle.fail('password_change', c.get('user').id, now)) {
    deps.logger.warn({ trace_id: c.get('traceId') }, 'password change blocked for too many attempts');
  }
}

async function blocked(deps: AppDeps, c: Context<AppEnv>, scope: ThrottleScope, key: string, now: Date): Promise<boolean> {
  const seconds = await deps.core.throttle.blockedFor(scope, key, now);
  if (seconds === null) return false;
  c.header('Retry-After', String(seconds));
  return true;
}

export function changePasswordHandler(deps: AppDeps): RouteHandler<typeof changePasswordRoute, AppEnv> {
  return async (c) => {
    const now = deps.clock.now();
    const user = c.get('user');
    const input = c.req.valid('json');
    if (await blocked(deps, c, 'password_change', user.id, now)) return errorResponse(c, TOO_MANY_PASSWORD_ATTEMPTS);
    try {
      const result = await deps.core.changePassword(user.id, c.get('sessionToken'), input, now);
      await deps.core.throttle.clear('password_change', user.id);
      return c.json(result, 200);
    } catch (error) {
      await countWrongPassword(deps, c, error, now);
      throw error;
    }
  };
}

export function updateProfileHandler(deps: AppDeps): RouteHandler<typeof updateProfileRoute, AppEnv> {
  return async (c) => {
    const now = deps.clock.now();
    const user = c.get('user');
    const input = c.req.valid('json');
    if (input.currentPassword !== undefined && (await blocked(deps, c, 'password_change', user.id, now))) {
      return errorResponse(c, TOO_MANY_PASSWORD_ATTEMPTS);
    }
    try {
      return c.json(await deps.core.updateProfile(user.id, input), 200);
    } catch (error) {
      await countWrongPassword(deps, c, error, now);
      throw error;
    }
  };
}

export function firstAccessStatusHandler(deps: AppDeps): RouteHandler<typeof firstAccessStatusRoute, AppEnv> {
  return async (c) => c.json({ open: await deps.core.firstAccessOpen() }, 200);
}

export function firstAccessHandler(deps: AppDeps): RouteHandler<typeof firstAccessRoute, AppEnv> {
  return async (c) => {
    const now = deps.clock.now();
    const input = c.req.valid('json');
    if (await blocked(deps, c, 'bootstrap', BOOTSTRAP_THROTTLE_KEY, now)) return errorResponse(c, TOO_MANY_FIRST_ACCESS_ATTEMPTS);
    const result = await deps.core.firstAccess(input, now);
    if (result === null) {
      if (await deps.core.throttle.fail('bootstrap', BOOTSTRAP_THROTTLE_KEY, now)) {
        deps.logger.warn({ trace_id: c.get('traceId') }, 'first access blocked for too many attempts');
      }
      return errorResponse(c, FIRST_ACCESS_DONE);
    }
    await deps.core.throttle.clear('bootstrap', BOOTSTRAP_THROTTLE_KEY);
    setSessionCookie(deps, c, result.session, now);
    return c.json(result.me, 201);
  };
}
