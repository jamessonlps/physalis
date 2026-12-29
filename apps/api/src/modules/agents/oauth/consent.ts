import { ApproveOauthRequestInput, ApproveOauthRequestResponse, DenyOauthRequestResponse, OauthRequestView } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import { getCookie } from 'hono/cookie';
import type { AppDeps, AppEnv } from '../../../platform/deps.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, ReplayedHeader, SESSION_SECURITY, WorkspaceParam } from '../../../platform/http/route-kit.ts';
import { ConnectionSummarySchema } from '../schemas.ts';
import { OAUTH_BROWSER_COOKIE } from './protocol.ts';

export const OauthRequestViewSchema = OauthRequestView.extend({}).openapi('OauthRequestView');
export const ApproveOauthRequestInputSchema = ApproveOauthRequestInput.extend({}).openapi('ApproveOauthRequestInput');
export const ApproveOauthRequestResponseSchema = ApproveOauthRequestResponse.extend({ connection: ConnectionSummarySchema }).openapi('ApproveOauthRequestResponse');
export const DenyOauthRequestResponseSchema = DenyOauthRequestResponse.extend({}).openapi('DenyOauthRequestResponse');

const RequestParams = WorkspaceParam.extend({ requestId: z.uuid() });

const NO_STORE = z.object({ 'Cache-Control': z.literal('no-store') });

const READ_ERRORS = {
  401: ERROR_RESPONSES.unauthenticated,
  403: ERROR_RESPONSES.forbidden,
  404: ERROR_RESPONSES.notFound,
  422: ERROR_RESPONSES.validation,
  500: ERROR_RESPONSES.internal,
} as const;

const BODYLESS_WRITE_ERRORS = {
  ...READ_ERRORS,
  409: ERROR_RESPONSES.idempotencyConflict,
  413: ERROR_RESPONSES.payloadTooLarge,
} as const;

const WRITE_ERRORS = {
  ...BODYLESS_WRITE_ERRORS,
  415: ERROR_RESPONSES.unsupportedMediaType,
} as const;

const BROWSER_NOTE =
  'Only the browser that opened the request (`/oauth/authorize` set its cookie) reads, approves or refuses it; another browser, an expired request (10 minutes) or one already ' +
  'decided gives 404 with `resource: oauth_request`. Only the person; an agent gets 403.';

export const getOauthRequestRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/oauth/requests/{requestId}',
  tags: ['Connections'],
  summary: 'Read an authorization request of an app',
  description: `What the consent screen shows: the app (its name, the host it gets the answer at and whether it is this computer), the scopes it asked for and until when the request waits. ${BROWSER_NOTE}`,
  security: SESSION_SECURITY,
  request: { params: RequestParams },
  responses: {
    200: { description: 'The pending request.', content: { 'application/json': { schema: OauthRequestViewSchema } } },
    ...READ_ERRORS,
  },
});

export const approveOauthRequestRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/oauth/requests/{requestId}/approve',
  tags: ['Connections'],
  summary: 'Authorize an app',
  description:
    'Creates the connection of kind `oauth` with its own agent, the write scopes and the places chosen (the same rules as creating a connection, without validity: the app renews its ' +
    'access while the connection lives), and a code that holds once for 60 seconds. `redirectTo` is the address to send the browser back to the app with the code, only in the first ' +
    'execution; the same key with the same request returns the connection, with `Idempotency-Replayed: true` and without `redirectTo`. ' +
    `${BROWSER_NOTE} The responses carry \`Cache-Control: no-store\`.`,
  security: SESSION_SECURITY,
  request: {
    params: RequestParams,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: ApproveOauthRequestInputSchema } } },
  },
  responses: {
    200: {
      description: 'The connection created and, in the first execution, the address back to the app.',
      headers: NO_STORE.extend(ReplayedHeader.partial().shape),
      content: { 'application/json': { schema: ApproveOauthRequestResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const denyOauthRequestRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/oauth/requests/{requestId}/deny',
  tags: ['Connections'],
  summary: 'Refuse the authorization of an app',
  description:
    'The request goes away, and `redirectTo` sends the browser back to the app with `error=access_denied`, only in the first execution (a repetition with the same key brings ' +
    `\`redirectTo: null\`). ${BROWSER_NOTE}`,
  security: SESSION_SECURITY,
  request: { params: RequestParams, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The address back to the app, or null in a repetition.',
      headers: NO_STORE.extend(ReplayedHeader.partial().shape),
      content: { 'application/json': { schema: DenyOauthRequestResponseSchema } },
    },
    ...BODYLESS_WRITE_ERRORS,
  },
});

export function getOauthRequestHandler(deps: AppDeps): RouteHandler<typeof getOauthRequestRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, requestId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    return c.json(await deps.core.getOauthRequest(ctx, requestId, getCookie(c, OAUTH_BROWSER_COOKIE) ?? '', deps.clock.now()), 200);
  };
}

export function approveOauthRequestHandler(deps: AppDeps): RouteHandler<typeof approveOauthRequestRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, requestId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const result = await deps.core.approveOauthRequest(
      ctx,
      requestId,
      getCookie(c, OAUTH_BROWSER_COOKIE) ?? '',
      c.req.valid('json'),
      c.req.valid('header')['idempotency-key'],
      deps.clock.now(),
    );
    c.header('Cache-Control', 'no-store');
    if (result.replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(result.response, 200);
  };
}

export function denyOauthRequestHandler(deps: AppDeps): RouteHandler<typeof denyOauthRequestRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, requestId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const result = await deps.core.denyOauthRequest(ctx, requestId, getCookie(c, OAUTH_BROWSER_COOKIE) ?? '', c.req.valid('header')['idempotency-key'], deps.clock.now());
    c.header('Cache-Control', 'no-store');
    if (result.replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(result.response, 200);
  };
}
