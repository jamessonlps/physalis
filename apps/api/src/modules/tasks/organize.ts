import { TaskId } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import {
  MoveTasksInputSchema,
  MoveTasksResponseSchema,
  SetTaskParentBodySchema,
  SetTaskParentResponseSchema,
  UndoMoveTasksInputSchema,
  UndoMoveTasksResponseSchema,
} from './schemas.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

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

export const moveTasksRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/tasks/move',
  tags: ['Tasks'],
  summary: 'Move tasks, with their subtasks, to another list',
  description:
    'Takes 1 to 100 tasks (`tasks`, each with the revision the caller read) to the list `toListId`, with the direct subtasks of each one; ' +
    'a subtask requested without its parent becomes a first-level task of the destination. The tasks go to the end of the list and the ref does not change. ' +
    'With `statusMap`, each status of the tasks that go needs an entry, with a status of the destination list; without it, each task gets the default status ' +
    '(`isDefault` of the hierarchy) of the same group in the destination. A list or task that does not exist, is archived or belongs to another workspace returns 404; ' +
    'a task that is already in the destination returns 422 `same_list`; a status with no destination returns 422 `status_mapping` or `status_outside_list`; a diverging revision returns 409 ' +
    `with \`details.reason: revision\`, moving none. ${IDEMPOTENT} The response lists the moved tasks (without the archived subtasks), with the new revision, which is the request of the undo.`,
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: MoveTasksInputSchema } } },
  },
  responses: {
    200: {
      description: 'The moved tasks; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED_HEADER,
      content: { 'application/json': { schema: MoveTasksResponseSchema } },
    },
    409: ERROR_RESPONSES.conflict,
    ...WRITE_ERRORS,
  },
});

export const undoMoveTasksRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/tasks/move/undo',
  tags: ['Tasks'],
  summary: 'Undo a task move',
  description:
    'Takes the `taskId` and `revision` pairs from the move response (1 to 1000) and returns each task, with the subtasks that went along, to the list, status, ' +
    'parent and position it had before, read from the activity (nothing of the earlier state comes from the request). It is partial: a task that changed after the move (or whose ' +
    'subtask changed, or whose earlier parent can no longer receive it) stays as it is, with `effect: kept`; it is not an error. A task that does not exist in the workspace returns 404. ' +
    IDEMPOTENT,
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: UndoMoveTasksInputSchema } } },
  },
  responses: {
    200: {
      description: 'The effect on each requested task; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED_HEADER,
      content: { 'application/json': { schema: UndoMoveTasksResponseSchema } },
    },
    409: ERROR_RESPONSES.idempotencyConflict,
    ...WRITE_ERRORS,
  },
});

export const setTaskParentRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/tasks/{task}/parent',
  tags: ['Tasks'],
  summary: 'Make the task a subtask of another, or promote it',
  description:
    'Accepts the id (UUID) or the ref (TASK-12) of the task. `parentTaskId` is the new parent, from the same list; `null` promotes the subtask to a list task. ' +
    'The task goes to the end of the siblings of the new level; list and status do not change, and only its revision goes up. A subtask has one level only: ' +
    'a parent that is already a subtask returns 422 `parent_is_subtask` and a task with subtasks (archived ones included) returns 422 `task_has_subtasks`; ' +
    '422 `parent_is_self`, `parent_outside_list`, `parent_archived` and `already_root` (promoting one that is already in the list) are also possible. ' +
    `A task or parent that does not exist, or belongs to another workspace, returns 404; a diverging revision returns 409 with \`details.reason: revision\`. ${IDEMPOTENT}`,
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({
      task: z.string().min(1).max(100).describe('The id (UUID) or the ref (TASK-12) of the task.'),
    }),
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: SetTaskParentBodySchema } } },
  },
  responses: {
    200: {
      description: 'The task with the new parent and the revision; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED_HEADER,
      content: { 'application/json': { schema: SetTaskParentResponseSchema } },
    },
    409: ERROR_RESPONSES.conflict,
    ...WRITE_ERRORS,
  },
});

export function moveTasksHandler(deps: AppDeps): RouteHandler<typeof moveTasksRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { response, replayed } = await deps.core.moveTasks(ctx, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function undoMoveTasksHandler(deps: AppDeps): RouteHandler<typeof undoMoveTasksRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { response, replayed } = await deps.core.undoMoveTasks(ctx, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function setTaskParentHandler(deps: AppDeps): RouteHandler<typeof setTaskParentRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const byId = TaskId.safeParse(task);
    const taskId = byId.success ? byId.data : (await deps.core.getTask(ctx, task)).id;
    const { response, replayed } = await deps.core.setTaskParent(ctx, { taskId, ...c.req.valid('json') }, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
