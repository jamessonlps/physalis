import { SetTaskFieldsInput, SetTaskFieldsResponse, TaskFieldsOutput, TaskId } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

const TaskFieldsOutputSchema = TaskFieldsOutput.extend({}).openapi('TaskFieldsOutput');
const SetTaskFieldsBodySchema = SetTaskFieldsInput.extend({}).openapi('SetTaskFieldsBody');
const SetTaskFieldsResponseSchema = SetTaskFieldsResponse.extend({}).openapi('SetTaskFieldsResponse');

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

export const listTaskFieldsRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/tasks/{task}/fields',
  tags: ['Fields'],
  summary: 'Field values of a task',
  description:
    'The values by field id, only for the fields active in the task list: text, date (YYYY-MM-DD) and the dropdown option id as text, number as number; ' +
    'a field with no value does not appear. `taskId` is the task id, even when the read was by ref. The value of a field the list does not activate (for example, after moving the task) ' +
    'stays stored and comes back when the field is activated again. An archived task, a deleted one or one from another workspace returns 404. Also works for an agent.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam.extend({ task: z.string().min(1).max(100).describe('The id (UUID) or the ref (TASK-12) of the task.') }) },
  responses: {
    200: { description: 'The field values of the task.', content: { 'application/json': { schema: TaskFieldsOutputSchema } } },
    ...READ_ERRORS,
  },
});

export const setTaskFieldsRoute = createRoute({
  method: 'patch',
  path: '/workspaces/{workspaceId}/tasks/{task}/fields',
  tags: ['Fields'],
  summary: 'Write and clear field values of a task',
  description:
    'Only the person writes values (an agent gets 403). Requires the `Idempotency-Key` header: the same key with the same request returns the stored response, ' +
    'with `Idempotency-Replayed: true`; with a different request, 409 with `details.reason: idempotency`. Only accepts the task id (UUID), never the ref. ' +
    'The body is a list of `{fieldId, value}` (1 to 50, one field at a time); `value` is text, a finite number or `null` (clear). ' +
    'The value follows the field type: text of 1 to 1000 characters (trimmed and in NFC; empty clears), a number from -1e15 to 1e15, a YYYY-MM-DD date that exists, ' +
    'or the id of an option of the field itself. 422 errors, all writing nothing: `empty_changes` on `body.changes`; `task_archived` on `path.taskId`; ' +
    '`unknown_field` (the field does not exist in the workspace), `field_not_active` (the field is not active in the task list; also applies to clearing) and `duplicate_field` on `body.changes[i].fieldId`; ' +
    '`invalid_value` (wrong type, out of range, a nonexistent date, text too big or with NUL) and `unknown_option` on `body.changes[i].value`. ' +
    'One invalid value fails the whole request. Each field that changes enters the task activity (`set_field_value`); a value equal to the one already there writes nothing, ' +
    'and the task revision does not change. The response brings the task values as they ended up.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ task: TaskId.describe('The id (UUID) of the task; the ref is not accepted on writes.') }),
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: SetTaskFieldsBodySchema } } },
  },
  responses: {
    200: {
      description: 'The field values of the task as they ended up; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: SetTaskFieldsResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export function listTaskFieldsHandler(deps: AppDeps): RouteHandler<typeof listTaskFieldsRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    return c.json(await deps.core.listTaskFields(await executionContext(deps, c, workspaceId), task), 200);
  };
}

export function setTaskFieldsHandler(deps: AppDeps): RouteHandler<typeof setTaskFieldsRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.setTaskFields(ctx, task, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
