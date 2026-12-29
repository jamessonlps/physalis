import { SetTaskRecurrenceInput, SetTaskRecurrenceResponse, TaskId, TaskRecurrenceOutput } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

const TaskRecurrenceOutputSchema = TaskRecurrenceOutput.extend({}).openapi('TaskRecurrenceOutput');
const SetTaskRecurrenceBodySchema = SetTaskRecurrenceInput.extend({}).openapi('SetTaskRecurrenceBody');
const SetTaskRecurrenceResponseSchema = SetTaskRecurrenceResponse.extend({}).openapi('SetTaskRecurrenceResponse');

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

export const getTaskRecurrenceRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/tasks/{task}/recurrence',
  tags: ['Tasks'],
  summary: 'Repeat rule of a task',
  description:
    'The rule (`rule`: `daily`, `weekly` with `weekdays` from 0 to 6, 0 is Sunday, `monthly` or `every_n_days` with `interval` from 1 to 365) and where the next date counts from ' +
    '(`from`: `due`, the due date, or `closed`, the day the task closed); `recurrence: null` when the task does not repeat. `taskId` is the task id, even when the ' +
    'read was by ref. An archived task, a deleted one or one from another workspace returns 404. Also works for an agent.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam.extend({ task: z.string().min(1).max(100).describe('The id (UUID) or the ref (TASK-12) of the task.') }) },
  responses: {
    200: { description: 'The repeat rule of the task.', content: { 'application/json': { schema: TaskRecurrenceOutputSchema } } },
    ...READ_ERRORS,
  },
});

export const setTaskRecurrenceRoute = createRoute({
  method: 'put',
  path: '/workspaces/{workspaceId}/tasks/{task}/recurrence',
  tags: ['Tasks'],
  summary: 'Write or remove the repeat rule of a task',
  description:
    'Only the person writes the rule (an agent gets 403). Requires the `Idempotency-Key` header: the same key with the same request returns the stored response, ' +
    'with `Idempotency-Replayed: true`; with a different request, 409 with `details.reason: idempotency`. Only accepts the task id (UUID), never the ref. ' +
    '`recurrence: null` stops repeating. The weekdays come out without repeats and in order. 422 errors, writing nothing: an invalid rule on `body.recurrence...` ' +
    '(weekly with no days, an interval outside 1 to 365, an unknown type or base) and `task_archived` on `path.taskId`. A rule that changes enters the activity ' +
    '(`set_recurrence`); the task revision does not change. When the task closes (the status enters the done group through the PATCH or the reorder), the next ' +
    'occurrence is born, only one per task, and the write response brings `spawnedRef`.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ task: TaskId.describe('The id (UUID) of the task; the ref is not accepted on writes.') }),
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: SetTaskRecurrenceBodySchema } } },
  },
  responses: {
    200: {
      description: 'The rule as it ended up; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: SetTaskRecurrenceResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export function getTaskRecurrenceHandler(deps: AppDeps): RouteHandler<typeof getTaskRecurrenceRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    return c.json(await deps.core.getTaskRecurrence(await executionContext(deps, c, workspaceId), task), 200);
  };
}

export function setTaskRecurrenceHandler(deps: AppDeps): RouteHandler<typeof setTaskRecurrenceRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.setTaskRecurrence(ctx, task, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
