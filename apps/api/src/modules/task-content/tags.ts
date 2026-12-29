import { TagId, TaskId } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import {
  CreateTagInputSchema,
  DeleteTagResponseSchema,
  ListTagsOutputSchema,
  SetTaskTagsBodySchema,
  SetTaskTagsResponseSchema,
  TagSchema,
  TaskTagsOutputSchema,
  UpdateTagBodySchema,
} from './schemas.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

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
  'Only the person writes tags (an agent gets 403). Requires the `Idempotency-Key` header: the same key with the same request returns the stored response, ' +
  'with `Idempotency-Replayed: true`; with a different request, 409 with `details.reason: idempotency`.';

export const listTagsRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/tags',
  tags: ['Tags'],
  summary: 'Tags of the workspace, with how many tasks use each one',
  description:
    'By creation and id. `taskCount` counts the non-archived, non-deleted tasks with the tag, subtasks and closed ones included. No pagination: the list is small.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam },
  responses: {
    200: { description: 'The tags of the workspace.', content: { 'application/json': { schema: ListTagsOutputSchema } } },
    ...READ_ERRORS,
  },
});

export const createTagRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/tags',
  tags: ['Tags'],
  summary: 'Create a tag',
  description:
    `${WRITE_NOTE} The name is unique in the workspace ignoring case, but accent-sensitive (a repeated name returns 422 with the code \`name_taken\` on \`name\`, ` +
    'also when two requests arrive together). The color is a key of the palette, never hex.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: CreateTagInputSchema } } },
  },
  responses: {
    201: { description: 'The created tag.', content: { 'application/json': { schema: TagSchema } } },
    200: {
      description: 'Idempotent replay: the tag this key already created.',
      headers: z.object({ 'Idempotency-Replayed': z.literal('true') }),
      content: { 'application/json': { schema: TagSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const updateTagRoute = createRoute({
  method: 'patch',
  path: '/workspaces/{workspaceId}/tags/{tagId}',
  tags: ['Tags'],
  summary: 'Rename the tag or change the color',
  description:
    `${WRITE_NOTE} The body brings the name, the color or both; with neither, 422 \`empty_changes\`. Changing only the case of the name is valid; the name of another tag returns 422 \`name_taken\`. ` +
    'Tags have no revision: the last write wins. The same name and the same color only store the response. A tag that does not exist in the workspace returns 404.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ tagId: TagId }),
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: UpdateTagBodySchema } } },
  },
  responses: {
    200: {
      description: 'The tag as it ended up; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: TagSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const deleteTagRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/tags/{tagId}',
  tags: ['Tags'],
  summary: 'Delete a tag',
  description:
    `${WRITE_NOTE} The tag leaves every task, archived ones included; tasks get no activity for it. A tag that does not exist in the workspace returns 404.`,
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam.extend({ tagId: TagId }), headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The id of the deleted tag; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: DeleteTagResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const listTaskTagsRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/tasks/{task}/tags',
  tags: ['Tags'],
  summary: 'Tags of a task',
  description: 'In the order they were applied to the task. Accepts the id (UUID) or the ref (TASK-12). An archived task returns 404.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam.extend({ task: z.string().min(1).max(100).describe('The id (UUID) or the ref (TASK-12) of the task.') }) },
  responses: {
    200: { description: 'The tags of the task.', content: { 'application/json': { schema: TaskTagsOutputSchema } } },
    ...READ_ERRORS,
  },
});

export const setTaskTagsRoute = createRoute({
  method: 'put',
  path: '/workspaces/{workspaceId}/tasks/{task}/tags',
  tags: ['Tags'],
  summary: 'Set the tags of a task',
  description:
    `${WRITE_NOTE} Only accepts the task id (UUID), never the ref. The body set is valid as a whole, in the order received and without repeats (the first occurrence counts), ` +
    'up to 50 tags. A tag that does not exist in the workspace returns 422 `unknown_tag` on `body.tagIds[i]`, writing nothing; an archived task returns 422 `task_archived` on `path.taskId`. ' +
    'Each tag added or removed enters the task activity; the task revision does not change. The same set in the same order writes nothing.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ task: TaskId.describe('The id (UUID) of the task; the ref is not accepted on writes.') }),
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: SetTaskTagsBodySchema } } },
  },
  responses: {
    200: {
      description: 'The set as it ended up; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: SetTaskTagsResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export function listTagsHandler(deps: AppDeps): RouteHandler<typeof listTagsRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    return c.json(await deps.core.listTags(ctx), 200);
  };
}

export function createTagHandler(deps: AppDeps): RouteHandler<typeof createTagRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { response, replayed } = await deps.core.createTag(ctx, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (!replayed) return c.json(response, 201);
    c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function updateTagHandler(deps: AppDeps): RouteHandler<typeof updateTagRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, tagId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.updateTag(ctx, tagId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function deleteTagHandler(deps: AppDeps): RouteHandler<typeof deleteTagRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, tagId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.deleteTag(ctx, tagId, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function listTaskTagsHandler(deps: AppDeps): RouteHandler<typeof listTaskTagsRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    return c.json(await deps.core.listTaskTags(await executionContext(deps, c, workspaceId), task), 200);
  };
}

export function setTaskTagsHandler(deps: AppDeps): RouteHandler<typeof setTaskTagsRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.setTaskTags(ctx, task, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
