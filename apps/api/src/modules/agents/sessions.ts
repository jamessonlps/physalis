import { AgentSessionId, ConnectionId, Cursor, PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX, WORK_PERIODS_PAGE_DEFAULT } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { ListSessionWritesOutputSchema, ListWorkPeriodsOutputSchema, WorkPeriodOutputSchema } from './schemas.ts';
import { ERROR_RESPONSES, executionContext, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

export const SessionParams = WorkspaceParam.extend({ sessionId: AgentSessionId });

export const SESSION_READ_ERRORS = {
  401: ERROR_RESPONSES.unauthenticated,
  403: ERROR_RESPONSES.forbidden,
  404: ERROR_RESPONSES.notFound,
  422: ERROR_RESPONSES.validation,
  500: ERROR_RESPONSES.internal,
} as const;

export const listAgentSessionsRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/agent-sessions',
  tags: ['Agent sessions'],
  summary: 'List the work periods of a connection',
  description:
    'The writes of a connection are grouped in work periods: a period opens with the first write and closes after 30 minutes without writing. ' +
    'Newest to oldest, with the state now (`open` or `closed`), the start, the last write and the end, the `connectionId` of the period and the ' +
    '`totals` of what the agent wrote in it (one count per operation, the same ones the `/writes` route totals). Cursor pagination: ' +
    '`nextCursor` is only valid for the same connection and is null on the last page. The `connectionId` filter is required; ' +
    'a connection that belongs to another workspace, or does not exist, returns 404.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    query: z.object({
      connectionId: ConnectionId.describe('The connection whose periods are listed.'),
      cursor: Cursor.optional().describe('The `nextCursor` of the previous page, uninterpreted.'),
      limit: z.coerce
        .number()
        .int()
        .min(1)
        .max(PAGE_LIMIT_MAX)
        .optional()
        .describe(`Periods per page, from 1 to ${String(PAGE_LIMIT_MAX)} (default ${String(WORK_PERIODS_PAGE_DEFAULT)}).`),
    }),
  },
  responses: {
    200: { description: 'The periods.', content: { 'application/json': { schema: ListWorkPeriodsOutputSchema } } },
    ...SESSION_READ_ERRORS,
  },
});

export const getAgentSessionRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/agent-sessions/{sessionId}',
  tags: ['Agent sessions'],
  summary: 'Read a work period, with its state',
  description: 'A period that belongs to another workspace, or does not exist, returns 404.',
  security: SESSION_SECURITY,
  request: { params: SessionParams },
  responses: {
    200: { description: 'The period, with the state now.', content: { 'application/json': { schema: WorkPeriodOutputSchema } } },
    ...SESSION_READ_ERRORS,
  },
});

export const listSessionWritesRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/agent-sessions/{sessionId}/writes',
  tags: ['Agent sessions'],
  summary: 'List the writes of a work period',
  description:
    'What the agent did in the work period, from the most recent write to the oldest: create space, folder, list and task, and update task. ' +
    'Each item brings the activity id, the operation, the instant and the target (`kind`, `id`, `ref` only on tasks, `name` with the current name or title and the place: ' +
    '`spaceId`, `folderId` and `listId`, the ancestors of the target, `null` where it does not apply), plus the field-by-field changes on updates (empty on creations). ' +
    'Cursor pagination: the `nextCursor` is only valid for this period and is null on the last page. ' +
    'Only the person reads (the agent gets 403); a period that belongs to another workspace, or does not exist, returns 404. Also works for the open period.',
  security: SESSION_SECURITY,
  request: {
    params: SessionParams,
    query: z.object({
      cursor: Cursor.optional().describe('The `nextCursor` of the previous page, uninterpreted.'),
      limit: z.coerce
        .number()
        .int()
        .min(1)
        .max(PAGE_LIMIT_MAX)
        .optional()
        .describe(`Items per page, from 1 to ${String(PAGE_LIMIT_MAX)} (default ${String(PAGE_LIMIT_DEFAULT)}).`),
    }),
  },
  responses: {
    200: { description: 'A page of writes.', content: { 'application/json': { schema: ListSessionWritesOutputSchema } } },
    ...SESSION_READ_ERRORS,
  },
});

export function listAgentSessionsHandler(deps: AppDeps): RouteHandler<typeof listAgentSessionsRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { connectionId, cursor, limit } = c.req.valid('query');
    const page = {
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    };
    return c.json(await deps.core.listWorkPeriods(ctx, connectionId, page, deps.clock.now()), 200);
  };
}

export function getAgentSessionHandler(deps: AppDeps): RouteHandler<typeof getAgentSessionRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, sessionId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    return c.json(await deps.core.getWorkPeriod(ctx, sessionId, deps.clock.now()), 200);
  };
}

export function listSessionWritesHandler(deps: AppDeps): RouteHandler<typeof listSessionWritesRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, sessionId } = c.req.valid('param');
    const { cursor, limit } = c.req.valid('query');
    const ctx = await executionContext(deps, c, workspaceId);
    const page = {
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    };
    return c.json(await deps.core.listSessionWrites(ctx, sessionId, page), 200);
  };
}
