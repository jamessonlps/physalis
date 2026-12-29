import {
  ArchiveTasksInput,
  ArchiveTasksResponse,
  CURSOR_MAX_LENGTH,
  ListArchivedTasksInput,
  ListArchivedTasksOutput,
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
  RestoreTasksInput,
  RestoreTasksResponse,
} from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

const ArchiveTasksInputSchema = ArchiveTasksInput.extend({}).openapi('ArchiveTasksInput');
const ArchiveTasksResponseSchema = ArchiveTasksResponse.extend({}).openapi('ArchiveTasksResponse');
const RestoreTasksInputSchema = RestoreTasksInput.extend({}).openapi('RestoreTasksInput');
const RestoreTasksResponseSchema = RestoreTasksResponse.extend({}).openapi('RestoreTasksResponse');
const ListArchivedTasksOutputSchema = ListArchivedTasksOutput.extend({}).openapi('ListArchivedTasksOutput');

const IDEMPOTENT =
  'Requires the `Idempotency-Key` header: the same key with the same request returns the previous response, with `Idempotency-Replayed: true`, ' +
  'before checking any revision; with a different request, 409 with `details.reason: idempotency`.';

const REPLAYED_HEADER = z.object({ 'Idempotency-Replayed': z.literal('true').optional() });

const WRITE_ERRORS = {
  401: ERROR_RESPONSES.unauthenticated,
  403: ERROR_RESPONSES.forbidden,
  404: ERROR_RESPONSES.notFound,
  413: ERROR_RESPONSES.payloadTooLarge,
  415: ERROR_RESPONSES.unsupportedMediaType,
  422: ERROR_RESPONSES.validation,
  500: ERROR_RESPONSES.internal,
} as const;

export const archiveTasksRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/tasks/archive',
  tags: ['Tasks'],
  summary: 'Archive tasks, with their subtasks',
  description:
    'Archives 1 to 100 tasks (`tasks`, each with the revision the caller read) and the still-active direct subtasks of each one, all with the same ' +
    'archive instant; a subtask requested without its parent is archived alone, and a subtask archived earlier is not touched. Each archived task raises its revision by 1. ' +
    'A task that does not exist, is deleted or belongs to another workspace returns 404; an already archived task returns 422 `task_archived` on `tasks.N.taskId`; ' +
    `a diverging revision returns 409 with \`details.reason: revision\`, archiving none. Only the person archives (an agent gets 403). ${IDEMPOTENT} ` +
    'The response lists the archived tasks (the requested ones and the subtasks that went along), with the new revision.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: ArchiveTasksInputSchema } } },
  },
  responses: {
    200: {
      description: 'The archived tasks; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED_HEADER,
      content: { 'application/json': { schema: ArchiveTasksResponseSchema } },
    },
    409: ERROR_RESPONSES.conflict,
    ...WRITE_ERRORS,
  },
});

export const restoreTasksRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/tasks/restore',
  tags: ['Tasks'],
  summary: 'Restore archived tasks, with the subtasks archived along with them',
  description:
    'Restores 1 to 100 archived tasks (`taskIds`, no revision: an archived task takes no other write) and, for each one, the direct subtasks archived ' +
    'along with it (the same archive instant). List, status, parent and position do not change; each restored task raises its revision by 1. ' +
    'A task that does not exist, is deleted or belongs to another workspace returns 404; a task that is not archived returns 422 `not_archived` on `taskIds.N`; ' +
    'a subtask whose parent is still archived and is not in the same request returns 422 `parent_still_archived`. ' +
    `Only the person restores (an agent gets 403). ${IDEMPOTENT}`,
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: RestoreTasksInputSchema } } },
  },
  responses: {
    200: {
      description: 'The restored tasks; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED_HEADER,
      content: { 'application/json': { schema: RestoreTasksResponseSchema } },
    },
    409: ERROR_RESPONSES.idempotencyConflict,
    ...WRITE_ERRORS,
  },
});

export const listArchivedTasksRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/archived-tasks',
  tags: ['Tasks'],
  summary: 'A page of the archived tasks',
  description:
    'Most recent to oldest (archive instant and id), with who archived and when, and how many subtasks were archived along. ' +
    'Archived, non-deleted tasks whose parent is not archived are included (a subtask archived with its parent goes under it). ' +
    '`q` matches the exact ref or a piece of the title, without accents and ignoring case; `total` counts all visible archived tasks, regardless of the search. ' +
    'Cursor pagination: the `nextCursor` is only valid for the same `q` (another one returns 422 `cursor_query_mismatch` on `query.cursor`).',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    query: z.object({
      q: ListArchivedTasksInput.shape.q.describe('The ref (ignoring case) or a piece of the title (without accents and ignoring case).'),
      cursor: z.string().min(1).max(CURSOR_MAX_LENGTH).optional().describe('The `nextCursor` of the previous page, uninterpreted.'),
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
    200: { description: 'The page of archived tasks.', content: { 'application/json': { schema: ListArchivedTasksOutputSchema } } },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    422: ERROR_RESPONSES.validation,
    500: ERROR_RESPONSES.internal,
  },
});

export function archiveTasksHandler(deps: AppDeps): RouteHandler<typeof archiveTasksRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { response, replayed } = await deps.core.archiveTasks(ctx, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function restoreTasksHandler(deps: AppDeps): RouteHandler<typeof restoreTasksRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { response, replayed } = await deps.core.restoreTasks(ctx, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function listArchivedTasksHandler(deps: AppDeps): RouteHandler<typeof listArchivedTasksRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { q, cursor, limit } = c.req.valid('query');
    const input: ListArchivedTasksInput = {
      ...(q === undefined ? {} : { q }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    };
    return c.json(await deps.core.listArchivedTasks(ctx, input), 200);
  };
}
