import { ListId, StatusId } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import {
  CreateStatusInputSchema,
  DeleteStatusQuerySchema,
  DeleteStatusResponseSchema,
  ListStatusesOutputSchema,
  ListStatusSchema,
  ReorderStatusInputSchema,
  ReplaceStatusesInputSchema,
  ReplaceStatusesResponseSchema,
  UpdateStatusBodySchema,
} from './schemas.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

const TAG = 'List statuses';

const ListParam = WorkspaceParam.extend({ listId: ListId });
const StatusParam = ListParam.extend({ statusId: StatusId });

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

const REPLAYED = z.object({ 'Idempotency-Replayed': z.literal('true').optional() });

const WRITE_NOTE =
  'Only the person writes statuses (an agent gets 403; the MCP token, 401). Requires the `Idempotency-Key` header: the same key with the same request returns the stored ' +
  'response, with `Idempotency-Replayed: true`; with a different request, 409 with `details.reason: idempotency`. The default of each group is always its first one ' +
  '(`isDefault`, recalculated on every write). An archived list, a nonexistent one or one from another workspace returns a list 404; a status that is not in the list, a status 404.';

export const listStatusesRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/lists/{listId}/statuses',
  tags: [TAG],
  summary: 'Statuses of the list, with how many tasks use each one',
  description:
    'By group (not_started, active, closed), position and id. `taskCount` counts the visible tasks (subtasks and closed ones included) and `archivedCount` the archived ones; ' +
    'with either above zero, deleting the status requires a destination.',
  security: SESSION_SECURITY,
  request: { params: ListParam },
  responses: {
    200: { description: 'The statuses of the list.', content: { 'application/json': { schema: ListStatusesOutputSchema } } },
    ...READ_ERRORS,
  },
});

export const createStatusRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/lists/{listId}/statuses',
  tags: [TAG],
  summary: 'Create a status at the end of the group',
  description:
    `${WRITE_NOTE} The name is unique in the list ignoring case (422 \`name_taken\` on \`name\`); the list has up to 30 statuses (422 \`status_limit\`). ` +
    'The color is a key of the categorical palette, never hex.',
  security: SESSION_SECURITY,
  request: {
    params: ListParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: CreateStatusInputSchema } } },
  },
  responses: {
    201: { description: 'The created status.', content: { 'application/json': { schema: ListStatusSchema } } },
    200: {
      description: 'Idempotent replay: the status this key already created.',
      headers: z.object({ 'Idempotency-Replayed': z.literal('true') }),
      content: { 'application/json': { schema: ListStatusSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const updateStatusRoute = createRoute({
  method: 'patch',
  path: '/workspaces/{workspaceId}/lists/{listId}/statuses/{statusId}',
  tags: [TAG],
  summary: 'Rename, change the color or change the group of the status',
  description:
    `${WRITE_NOTE} The body brings the name, the color, the group or more than one; with none, 422 \`empty_changes\`. Name and color: the last write wins. ` +
    'Changing the group moves the status to the end of the new group; leaving not_started or closed without a status returns 422 `last_in_group` on `group`. Tasks do not change revision nor create a recurrence occurrence.',
  security: SESSION_SECURITY,
  request: {
    params: StatusParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: UpdateStatusBodySchema } } },
  },
  responses: {
    200: {
      description: 'The status as it ended up; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: ListStatusSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const reorderStatusRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/lists/{listId}/statuses/{statusId}/reorder',
  tags: [TAG],
  summary: 'Reorder the status within the group',
  description:
    `${WRITE_NOTE} Like reordering a task: with \`beforeStatusId\`, right after it; with only \`afterStatusId\`, right before it; with neither, at the end of the group. ` +
    'A neighbor that changed group or disappeared (and an out-of-order pair) returns 409 with `details.reason: order`. The first of the group becomes the default.',
  security: SESSION_SECURITY,
  request: {
    params: StatusParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: ReorderStatusInputSchema } } },
  },
  responses: {
    200: {
      description: 'The status with the default recalculated; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: ListStatusSchema } },
    },
    ...WRITE_ERRORS,
    409: ERROR_RESPONSES.statusReorderConflict,
  },
});

export const deleteStatusRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/lists/{listId}/statuses/{statusId}',
  tags: [TAG],
  summary: 'Delete the status, moving its tasks to the destination',
  description:
    `${WRITE_NOTE} With tasks (archived included), \`targetStatusId\` is required (422 \`destination_required\`); the destination must be another status of the list ` +
    '(422 `destination_is_source` or `status_outside_list` on `targetStatusId`; one that does not exist returns a status 404). The last status of not_started or closed returns 422 `last_in_group`. ' +
    'Each moved task raises its revision and enters its activity; no recurrence occurrence is born, not even with a closed destination.',
  security: SESSION_SECURITY,
  request: { params: StatusParam, query: DeleteStatusQuerySchema, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The deleted status and how many tasks went to the destination; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: DeleteStatusResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const replaceStatusesRoute = createRoute({
  method: 'put',
  path: '/workspaces/{workspaceId}/lists/{listId}/statuses',
  tags: [TAG],
  summary: 'Replace the statuses of the list with a template or with those of another list',
  description:
    `${WRITE_NOTE} A status with the same name (ignoring case) and the same group keeps its id and gets the new color and position; the others go away, and their tasks ` +
    'go to the first status of the same group. An unknown template returns 422 `unknown_template`; the list itself, 422 `same_list`; a group with tasks and no status in the new set, ' +
    '422 `status_mapping`; a source list that does not exist, a list 404.',
  security: SESSION_SECURITY,
  request: {
    params: ListParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: ReplaceStatusesInputSchema } } },
  },
  responses: {
    200: {
      description: 'The statuses as they ended up and how many tasks changed status; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: ReplaceStatusesResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export function listStatusesHandler(deps: AppDeps): RouteHandler<typeof listStatusesRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, listId } = c.req.valid('param');
    return c.json(await deps.core.listStatuses(await executionContext(deps, c, workspaceId), listId), 200);
  };
}

export function createStatusHandler(deps: AppDeps): RouteHandler<typeof createStatusRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, listId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.createStatus(ctx, listId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (!replayed) return c.json(response, 201);
    c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function updateStatusHandler(deps: AppDeps): RouteHandler<typeof updateStatusRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, listId, statusId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.updateStatus(ctx, listId, statusId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function reorderStatusHandler(deps: AppDeps): RouteHandler<typeof reorderStatusRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, listId, statusId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.reorderStatus(ctx, listId, statusId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function deleteStatusHandler(deps: AppDeps): RouteHandler<typeof deleteStatusRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, listId, statusId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.deleteStatus(ctx, listId, statusId, c.req.valid('query'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function replaceStatusesHandler(deps: AppDeps): RouteHandler<typeof replaceStatusesRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, listId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.replaceStatuses(ctx, listId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
