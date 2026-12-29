import { TaskId } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import {
  CreateTaskInputSchema,
  ReorderTaskBodySchema,
  ReorderTaskResponseSchema,
  TaskOutputSchema,
  UpdateTaskBodySchema,
  UpdatedTaskOutputSchema,
} from './schemas.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

export const createTaskRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/tasks',
  tags: ['Tasks'],
  summary: 'Create a task',
  description:
    'Requires the `Idempotency-Key` header. The same key with the same request returns the task again, ' +
    'with 200 and `Idempotency-Replayed: true`; with a different request, 409.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: CreateTaskInputSchema } } },
  },
  responses: {
    201: { description: 'Task created, as the core reads it.', content: { 'application/json': { schema: TaskOutputSchema } } },
    200: {
      description: 'Idempotent replay: the task already created by this key, read now.',
      headers: z.object({ 'Idempotency-Replayed': z.literal('true') }),
      content: { 'application/json': { schema: TaskOutputSchema } },
    },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    409: ERROR_RESPONSES.conflict,
    413: ERROR_RESPONSES.payloadTooLarge,
    415: ERROR_RESPONSES.unsupportedMediaType,
    422: ERROR_RESPONSES.validation,
    500: ERROR_RESPONSES.internal,
  },
});

export const getTaskRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/tasks/{task}',
  tags: ['Tasks'],
  summary: 'Read a task by id or by ref',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({
      task: z.string().min(1).max(100).describe('The id (UUID) or the ref (TASK-12).'),
    }),
  },
  responses: {
    200: { description: 'The task.', content: { 'application/json': { schema: TaskOutputSchema } } },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    422: ERROR_RESPONSES.validation,
    500: ERROR_RESPONSES.internal,
  },
});

export const updateTaskRoute = createRoute({
  method: 'patch',
  path: '/workspaces/{workspaceId}/tasks/{task}',
  tags: ['Tasks'],
  summary: 'Update the fields of a task, with the expected revision',
  description:
    'Only accepts the task id (UUID), never the ref. The body brings the revision the caller read (`expectedRevision`) and only the fields ' +
    'to change (`changes`): an absent field does not change, `null` clears the fields that accept empty and a field outside the list returns 422. ' +
    'A current revision different from the expected one returns 409 with `details.reason: revision`, writing nothing. Requires the `Idempotency-Key` header: ' +
    'the same key with the same request returns the task again, with `Idempotency-Replayed: true`, before checking the revision; ' +
    'with a different request, 409 with `details.reason: idempotency`. The response is the task read after the write, with `spawnedRef`: the ref of the next ' +
    'occurrence when the write closed a recurring task (the status entered the done group), or null; a replay returns the same ref.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ task: TaskId.describe('The id (UUID) of the task; the ref is not accepted on writes.') }),
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: UpdateTaskBodySchema } } },
  },
  responses: {
    200: {
      description: 'The task read after the write and `spawnedRef`; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: z.object({ 'Idempotency-Replayed': z.literal('true').optional() }),
      content: { 'application/json': { schema: UpdatedTaskOutputSchema } },
    },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    409: ERROR_RESPONSES.conflict,
    413: ERROR_RESPONSES.payloadTooLarge,
    415: ERROR_RESPONSES.unsupportedMediaType,
    422: ERROR_RESPONSES.validation,
    500: ERROR_RESPONSES.internal,
  },
});

export const reorderTaskRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/tasks/{task}/reorder',
  tags: ['Tasks'],
  summary: 'Change the position of a task in the column and, if `statusId` comes, the status',
  description:
    'Accepts the id (UUID) or the ref (TASK-12) of the task. `beforeTaskId` is the neighbor that stays before the task in the new position and `afterTaskId` ' +
    'the one that stays after, `null` at the ends of the column; `statusId` only comes when moving to another column. The column is that of the sibling tasks ' +
    '(same list and same parent) with the destination status. A neighbor that left the column, or both in inverted order, returns 409 with ' +
    '`details.reason: order`: re-read the list and try again. A current revision different from the expected one returns 409 with `details.reason: revision`. ' +
    'Dropping the task where it already is writes nothing and does not change the revision. Requires the `Idempotency-Key` header: the same key with the same request ' +
    'returns the previous response, with `Idempotency-Replayed: true`, before checking the revision; with a different request, 409 with `details.reason: idempotency`. ' +
    'The response brings only the id, the ref, the status, the revision and `spawnedRef` (the ref of the next occurrence when the move closed a recurring task, ' +
    'or null); the position does not leave the API.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({
      task: z.string().min(1).max(100).describe('The id (UUID) or the ref (TASK-12) of the task.'),
    }),
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: ReorderTaskBodySchema } } },
  },
  responses: {
    200: {
      description: 'The task after the write (id, ref, status and revision); with `Idempotency-Replayed: true` when the request is a replay.',
      headers: z.object({ 'Idempotency-Replayed': z.literal('true').optional() }),
      content: { 'application/json': { schema: ReorderTaskResponseSchema } },
    },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    409: ERROR_RESPONSES.reorderConflict,
    413: ERROR_RESPONSES.payloadTooLarge,
    415: ERROR_RESPONSES.unsupportedMediaType,
    422: ERROR_RESPONSES.validation,
    500: ERROR_RESPONSES.internal,
  },
});

export function createTaskHandler(deps: AppDeps): RouteHandler<typeof createTaskRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { task, replayed } = await deps.core.createTaskAndRead(ctx, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (!replayed) return c.json(task, 201);
    c.header('Idempotency-Replayed', 'true');
    return c.json(task, 200);
  };
}

export function getTaskHandler(deps: AppDeps): RouteHandler<typeof getTaskRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    return c.json(await deps.core.getTask(await executionContext(deps, c, workspaceId), task), 200);
  };
}

export function updateTaskHandler(deps: AppDeps): RouteHandler<typeof updateTaskRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { task: updated, spawnedRef, replayed } = await deps.core.updateTaskAndRead(
      ctx,
      { taskId: task, ...c.req.valid('json') },
      c.req.valid('header')['idempotency-key'],
    );
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json({ ...updated, spawnedRef }, 200);
  };
}

export function reorderTaskHandler(deps: AppDeps): RouteHandler<typeof reorderTaskRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const byId = TaskId.safeParse(task);
    const taskId = byId.success ? byId.data : (await deps.core.getTask(ctx, task)).id;
    const { response, replayed } = await deps.core.reorderTask(
      ctx,
      { taskId, ...c.req.valid('json') },
      c.req.valid('header')['idempotency-key'],
    );
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

