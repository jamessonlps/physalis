import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { BulkUpdateTasksInputSchema, BulkUpdateTasksResponseSchema, UndoBulkUpdateTasksInputSchema, UndoBulkUpdateTasksResponseSchema } from './schemas.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

const IDEMPOTENT =
  'Requires the `Idempotency-Key` header: the same key with the same request returns the previous response, with `Idempotency-Replayed: true`; ' +
  'with a different request, 409 with `details.reason: idempotency`.';

const REPLAYED_HEADER = z.object({ 'Idempotency-Replayed': z.literal('true').optional() });

const WRITE_ERRORS = {
  401: ERROR_RESPONSES.unauthenticated,
  403: ERROR_RESPONSES.forbidden,
  404: ERROR_RESPONSES.notFound,
  409: ERROR_RESPONSES.idempotencyConflict,
  413: ERROR_RESPONSES.payloadTooLarge,
  415: ERROR_RESPONSES.unsupportedMediaType,
  422: ERROR_RESPONSES.validation,
  500: ERROR_RESPONSES.internal,
} as const;

export const bulkUpdateTasksRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/tasks/bulk',
  tags: ['Tasks'],
  summary: 'Change several tasks of a list at once',
  description:
    'Applies the same changes (`changes`: status, priority, type, start, due date, assignee, estimate, tags to add and remove and field values; ' +
    'not title or description) to each of 1 to 100 tasks (`tasks`, each with the revision the caller read), all from the same list; subtasks do not go along. ' +
    'It is partial: each refused task comes in `skipped` with the reason (`not_found` if it does not exist in the workspace, with a null `ref`; `archived`; `conflict` if the revision ' +
    'is not the expected one; `start_after_due` if the start would end up after the due date) and the others proceed. A task that already had the values comes in `unchanged`, with no ' +
    'new revision. Each changed task raises its revision by 1 (also when only a tag or field changed) and, if it entered a closed status and has a repeat rule, ' +
    'brings the next occurrence in `spawnedRef`. If no requested task exists in the workspace, 404 without writing anything. The whole request returns 422 without writing anything with ' +
    '`empty_changes`, `tag_in_both`, `duplicate_task`, `tasks_in_different_lists`, `status_outside_list`, `unknown_tag`, `unknown_field`, `field_not_active`, ' +
    '`unknown_option` or a field value of the wrong type, and with more than 100 tasks; an assignee that is not in the workspace returns 404. ' +
    `${IDEMPOTENT} The response brings, for each changed task, the new revision, which is the request of the undo.`,
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: BulkUpdateTasksInputSchema } } },
  },
  responses: {
    200: {
      description: 'The changed tasks, the refused ones with the reason and the ones that already had the values; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED_HEADER,
      content: { 'application/json': { schema: BulkUpdateTasksResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const undoBulkUpdateTasksRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/tasks/bulk/undo',
  tags: ['Tasks'],
  summary: 'Undo a bulk change',
  description:
    'Takes the `taskId` and `revision` pairs from the bulk response (1 to 100) and returns each task to what it was before (core, tags and field values, ' +
    'read from the activity; nothing of the earlier state comes from the request). It is partial and never a per-task error: a task that changed after the bulk (another revision, ' +
    'a tag or field changed, archived), whose earlier tag, field or option no longer exists, or whose revision is not from a bulk, stays as it is, with ' +
    '`effect: kept` and `reason: changed_after_bulk`. The occurrence created by the bulk when closing a recurring task stays and comes in `keptOccurrence`. ' +
    `A task that does not exist in the workspace returns 404, undoing none; more than 100 steps returns 422. ${IDEMPOTENT}`,
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: UndoBulkUpdateTasksInputSchema } } },
  },
  responses: {
    200: {
      description: 'The effect on each requested task; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED_HEADER,
      content: { 'application/json': { schema: UndoBulkUpdateTasksResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export function bulkUpdateTasksHandler(deps: AppDeps): RouteHandler<typeof bulkUpdateTasksRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { response, replayed } = await deps.core.bulkUpdateTasks(ctx, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function undoBulkUpdateTasksHandler(deps: AppDeps): RouteHandler<typeof undoBulkUpdateTasksRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { response, replayed } = await deps.core.undoBulkUpdateTasks(ctx, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
