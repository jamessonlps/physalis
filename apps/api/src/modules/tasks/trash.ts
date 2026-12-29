import {
  CURSOR_MAX_LENGTH,
  DeleteTaskResponse,
  ListTrashOutput,
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
  PurgeTrashedTaskResponse,
  REVISION_MAX,
  RestoreFromTrashResponse,
  TRASH_RETENTION_DAYS,
  TaskId,
  type ListTrashInput,
} from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

const DeleteTaskResponseSchema = DeleteTaskResponse.extend({}).openapi('DeleteTaskResponse');
const RestoreFromTrashResponseSchema = RestoreFromTrashResponse.extend({}).openapi('RestoreFromTrashResponse');
const PurgeTrashedTaskResponseSchema = PurgeTrashedTaskResponse.extend({}).openapi('PurgeTrashedTaskResponse');
const ListTrashOutputSchema = ListTrashOutput.extend({}).openapi('ListTrashOutput');

const TaskParam = WorkspaceParam.extend({ task: TaskId.describe('The id (UUID) of the task; the ref is not valid on these routes.') });

const IDEMPOTENT =
  'Requires the `Idempotency-Key` header: the same key with the same request returns the previous response, with `Idempotency-Replayed: true`; ' +
  'with a different request, 409 with `details.reason: idempotency`.';

const REPLAYED_HEADER = z.object({ 'Idempotency-Replayed': z.literal('true').optional() });

const ONLY_PERSON = 'Only the person (an agent gets 403; the MCP token, 401).';

export const deleteTaskRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/tasks/{task}',
  tags: ['Trash'],
  summary: 'Send the task to the Trash',
  description:
    `Marks the task as deleted (an archived one too) and takes it, with the direct subtasks that were not yet deleted, to the "Trash", where it stays ${String(TRASH_RETENTION_DAYS)} days ` +
    'and can be restored. All get the same `deletedAt` and the actor who deleted; each one raises its revision by 1 and enters the activity. ' +
    '`expectedRevision` is the revision in which the caller saw the task. A task that does not exist, is already in the Trash or belongs to another workspace returns 404; ' +
    `a diverging revision returns 409 with \`details.reason: revision\`, deleting nothing. ${ONLY_PERSON} ${IDEMPOTENT} ` +
    'The response lists the tasks that went (the requested one and the subtasks) with the new revision.',
  security: SESSION_SECURITY,
  request: {
    params: TaskParam,
    headers: IdempotencyHeader,
    query: z.object({
      expectedRevision: z.coerce.number().int().min(1).max(REVISION_MAX).describe('The revision of the task the caller read.'),
    }),
  },
  responses: {
    200: {
      description: 'The tasks that went to the Trash; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED_HEADER,
      content: { 'application/json': { schema: DeleteTaskResponseSchema } },
    },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    409: ERROR_RESPONSES.conflict,
    413: ERROR_RESPONSES.payloadTooLarge,
    422: ERROR_RESPONSES.validation,
    500: ERROR_RESPONSES.internal,
  },
});

export const restoreFromTrashRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/tasks/{task}/restore-from-trash',
  tags: ['Trash'],
  summary: 'Restore a task from the Trash',
  description:
    'Brings back the task and the subtasks deleted along with it (the same `deletedAt`); a subtask deleted alone, earlier, stays in the Trash. No body. ' +
    'List, parent, position and archiving stay as they were; the status goes back to what it was (or the list default, if it no longer exists); each task raises its revision by 1. ' +
    'A task that does not exist (also one the purge already deleted) or belongs to another workspace returns 404. 422 on `taskId`: `not_in_trash` (the task is active or archived, or is past the ' +
    `${String(TRASH_RETENTION_DAYS)} days), \`parent_in_trash\` (the subtask only returns with its parent, which is still in the Trash) and \`list_gone\` (the list of origin, its folder or its space is archived). ` +
    `${ONLY_PERSON} ${IDEMPOTENT}`,
  security: SESSION_SECURITY,
  request: { params: TaskParam, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The restored tasks; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED_HEADER,
      content: { 'application/json': { schema: RestoreFromTrashResponseSchema } },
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

export const listTrashRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/trash',
  tags: ['Trash'],
  summary: 'A page of the Trash',
  description:
    `From the most recent deletion to the oldest, the tasks and the docs deleted less than ${String(TRASH_RETENTION_DAYS)} days ago, together, each one with its \`kind\` (\`task\` or \`doc\`), who deleted and when, when the purge deletes them (\`purgeAt\`) ` +
    'and how many days are left (`daysLeft`, from 0 to 30). A task brings where it came from (`origin`: the list, the folder and the space, and `available` false when restoring would give `list_gone`) and how many subtasks went along; ' +
    'a doc brings its ref and title, where it came from (`origin`: the location, the names of the space, the folder and the list, and `available` false when restoring would give `location_archived`) and whether it was archived (`archived`, it comes back archived). ' +
    'A subtask deleted with its parent goes under it and does not appear alone. `total` counts all those in the Trash, tasks and docs. ' +
    'Cursor pagination: the `nextCursor` is only valid for this query (another text returns 422 `invalid_cursor` on `query.cursor`). Only the person (an agent gets 403; the MCP token, 401).',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    query: z.object({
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
    200: { description: 'The page of the Trash.', content: { 'application/json': { schema: ListTrashOutputSchema } } },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    422: ERROR_RESPONSES.validation,
    500: ERROR_RESPONSES.internal,
  },
});

export const purgeTrashedTaskRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/trash/{task}',
  tags: ['Trash'],
  summary: 'Permanently delete a task from the Trash',
  description:
    'Deletes for good the task that is already in the Trash (one past the 30 days that the purge has not deleted yet counts), its subtasks and what depends on them (comments, checklists, links, ' +
    'chunks and vectors); the attachments become orphans for the file cleanup. One permanent-deletion activity is left, with only the ref. It cannot be undone. ' +
    'A task that does not exist (also one the purge already deleted) or belongs to another workspace returns 404; a task that is not in the Trash returns 422 `not_in_trash` on `taskId`. ' +
    `${ONLY_PERSON} ${IDEMPOTENT}`,
  security: SESSION_SECURITY,
  request: { params: TaskParam, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The deleted tasks (the requested one and the subtasks), with only the id and the ref; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED_HEADER,
      content: { 'application/json': { schema: PurgeTrashedTaskResponseSchema } },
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

export function deleteTaskHandler(deps: AppDeps): RouteHandler<typeof deleteTaskRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.deleteTask(ctx, task, { expectedRevision: c.req.valid('query').expectedRevision }, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function restoreFromTrashHandler(deps: AppDeps): RouteHandler<typeof restoreFromTrashRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.restoreFromTrash(ctx, task, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function purgeTrashedTaskHandler(deps: AppDeps): RouteHandler<typeof purgeTrashedTaskRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.purgeTrashedTask(ctx, task, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function listTrashHandler(deps: AppDeps): RouteHandler<typeof listTrashRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { cursor, limit } = c.req.valid('query');
    const input: ListTrashInput = { ...(cursor === undefined ? {} : { cursor }), ...(limit === undefined ? {} : { limit }) };
    return c.json(await deps.core.listTrash(ctx, input), 200);
  };
}
