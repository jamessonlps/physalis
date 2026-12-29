import { ConnectionId } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import {
  ConnectionSummarySchema,
  CreateConnectionInputSchema,
  CreateConnectionResponseSchema,
  ListConnectionsOutputSchema,
  UpdateConnectionInputSchema,
} from './schemas.ts';
import {
  ERROR_RESPONSES,
  executionContext,
  IdempotencyHeader,
  ReplayedHeader,
  SESSION_SECURITY,
  WorkspaceParam,
} from '../../platform/http/route-kit.ts';

const NO_STORE = z.object({ 'Cache-Control': z.literal('no-store') });

const ConnectionParams = WorkspaceParam.extend({ connectionId: ConnectionId });

const READ_ERRORS = {
  401: ERROR_RESPONSES.unauthenticated,
  403: ERROR_RESPONSES.forbidden,
  404: ERROR_RESPONSES.notFound,
  422: ERROR_RESPONSES.validation,
  500: ERROR_RESPONSES.internal,
} as const;

const WRITE_ERRORS = {
  ...READ_ERRORS,
  409: ERROR_RESPONSES.idempotencyConflict,
  413: ERROR_RESPONSES.payloadTooLarge,
  415: ERROR_RESPONSES.unsupportedMediaType,
} as const;

const REPLAY_NOTE =
  'Requires the `Idempotency-Key` header: the same key with the same request returns the stored response, with `Idempotency-Replayed: true`; ' +
  'with a different request, 409 with `details.reason: idempotency`.';

export const listConnectionsRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/connections',
  tags: ['Connections'],
  summary: 'List the connections of the workspace',
  description:
    'Newest to oldest, with the agent, the write scopes, the places (each with the names of the place and its ancestors), the validity, the last use, the revocation ' +
    'and the open work period (`null` when there is none). Never returns the token text or its hash. Only the person reads; an agent gets 403.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam },
  responses: {
    200: { description: 'The connections, without the token text.', content: { 'application/json': { schema: ListConnectionsOutputSchema } } },
    ...READ_ERRORS,
  },
});

export const getConnectionRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/connections/{connectionId}',
  tags: ['Connections'],
  summary: 'Read a connection',
  description: 'A connection that belongs to another workspace, or does not exist, returns 404.',
  security: SESSION_SECURITY,
  request: { params: ConnectionParams },
  responses: {
    200: { description: 'The connection, without the token text.', content: { 'application/json': { schema: ConnectionSummarySchema } } },
    ...READ_ERRORS,
  },
});

export const createConnectionRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/connections',
  tags: ['Connections'],
  summary: 'Create a connection for an agent',
  description:
    'Only the person creates connections; a connection token does not open this API. The connection has its own agent, named after it, the write scopes ' +
    '(`scopes`, without repetition; an empty list gives a read-only connection: reading is always allowed), the places (`places`: the workspace, or 1 to 20 spaces, folders or lists; ' +
    'a place repeated or inside another one is dropped, so the response brings the smallest set that covers the same place; a place that does not exist returns 404 with its `resource`) ' +
    'and the validity (`expiresInDays`: 30, 90, 365 or null for none; default 90). The agent writes without opening a session: its writes are grouped in work periods. ' +
    'The `token` text appears **only once**, in the 201 response of the first execution, and is never stored: save it right away. The same key with the same request returns ' +
    'the same connection, with 200 and `Idempotency-Replayed: true`, **without the `token` field**; whoever lost the first response revokes the connection and creates another. ' +
    'With a different request, 409 with `details.reason: idempotency`. The responses carry `Cache-Control: no-store`.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: CreateConnectionInputSchema } } },
  },
  responses: {
    201: {
      description: 'Connection created, with the token text, which does not appear again.',
      headers: NO_STORE,
      content: { 'application/json': { schema: CreateConnectionResponseSchema } },
    },
    200: {
      description: 'Idempotent replay: the summary of the connection this key already created, without the `token` field.',
      headers: NO_STORE.extend(ReplayedHeader.shape),
      content: { 'application/json': { schema: CreateConnectionResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const updateConnectionRoute = createRoute({
  method: 'patch',
  path: '/workspaces/{workspaceId}/connections/{connectionId}',
  tags: ['Connections'],
  summary: 'Edit a connection',
  description:
    'The body brings `name` (also renames the agent), `scopes` (the new list replaces the old one) and/or `places` (the new set replaces the old one, with the same rule as the creation); ' +
    `at least one of them. The validity does not change. The next call of the agent already sees the change. ${REPLAY_NOTE}`,
  security: SESSION_SECURITY,
  request: {
    params: ConnectionParams,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: UpdateConnectionInputSchema } } },
  },
  responses: {
    200: {
      description: 'The connection as it ended up; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: ReplayedHeader.partial(),
      content: { 'application/json': { schema: ConnectionSummarySchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const revokeConnectionRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/connections/{connectionId}',
  tags: ['Connections'],
  summary: 'Revoke a connection',
  description:
    `Revoking the same connection again, with another key, does not change the date of the first revocation. What the agent already did stays. ${REPLAY_NOTE} ` +
    'A connection that belongs to another workspace, or does not exist, returns 404.',
  security: SESSION_SECURITY,
  request: { params: ConnectionParams, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The revoked connection; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: ReplayedHeader.partial(),
      content: { 'application/json': { schema: ConnectionSummarySchema } },
    },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    409: ERROR_RESPONSES.idempotencyConflict,
    413: ERROR_RESPONSES.payloadTooLarge,
    422: ERROR_RESPONSES.validation,
    500: ERROR_RESPONSES.internal,
  },
});

export function listConnectionsHandler(deps: AppDeps): RouteHandler<typeof listConnectionsRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    return c.json({ items: await deps.core.listConnections(ctx, deps.clock.now()) }, 200);
  };
}

export function getConnectionHandler(deps: AppDeps): RouteHandler<typeof getConnectionRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, connectionId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    return c.json(await deps.core.getConnection(ctx, connectionId, deps.clock.now()), 200);
  };
}

export function createConnectionHandler(deps: AppDeps): RouteHandler<typeof createConnectionRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { response, replayed } = await deps.core.createConnection(ctx, c.req.valid('json'), c.req.valid('header')['idempotency-key'], deps.clock.now());
    c.header('Cache-Control', 'no-store');
    if (!replayed) return c.json(response, 201);
    c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function updateConnectionHandler(deps: AppDeps): RouteHandler<typeof updateConnectionRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, connectionId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.updateConnection(
      ctx,
      connectionId,
      c.req.valid('json'),
      c.req.valid('header')['idempotency-key'],
      deps.clock.now(),
    );
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function revokeConnectionHandler(deps: AppDeps): RouteHandler<typeof revokeConnectionRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, connectionId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.revokeConnection(ctx, connectionId, c.req.valid('header')['idempotency-key'], deps.clock.now());
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
