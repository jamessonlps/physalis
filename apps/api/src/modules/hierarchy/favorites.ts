import { ListId } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { FavoriteWriteResponseSchema, ListFavoritesOutputSchema } from './schemas.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

const TAGS = ['Favorites'];
const ListParam = WorkspaceParam.extend({ listId: ListId });
const TaskParam = WorkspaceParam.extend({ task: z.string().min(1).max(100).describe('The id (UUID) or the ref (TASK-12) of the task.') });

const READ_ERRORS = {
  401: ERROR_RESPONSES.unauthenticated,
  403: ERROR_RESPONSES.forbidden,
  404: ERROR_RESPONSES.notFound,
  422: ERROR_RESPONSES.validation,
  500: ERROR_RESPONSES.internal,
} as const;

const WRITE_ERRORS = { ...READ_ERRORS, 409: ERROR_RESPONSES.idempotencyConflict } as const;

const REPLAYED = z.object({ 'Idempotency-Replayed': z.literal('true').optional() });

const WRITE_NOTE =
  'Only the person favorites (an agent gets 403) and favorites belong to the person: each person sees only their own. Requires the `Idempotency-Key` header: the same key with the same request returns ' +
  `the stored response, with \`Idempotency-Replayed: true\`; with a different request, 409 with \`details.reason: idempotency\`. ` +
  'Favoriting is a preference, not content: it does not enter the task activity and does not change its revision.';

export const listFavoritesRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/favorites',
  tags: TAGS,
  summary: 'Favorites of the person',
  description:
    'The lists and tasks the person favorited, each group in the order they were favorited (instant and id). Without the list name or place: the screen builds them from the hierarchy. ' +
    'An archived or deleted task and an archived list do not come out (restoring brings them back); a closed task stays. An agent gets 403.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam },
  responses: {
    200: { description: 'The favorites of the person.', content: { 'application/json': { schema: ListFavoritesOutputSchema } } },
    ...READ_ERRORS,
  },
});

const WRITE_RESPONSES = (what: string) =>
  ({
    200: {
      description: `${what} With \`Idempotency-Replayed: true\` when the request is a replay.`,
      headers: REPLAYED,
      content: { 'application/json': { schema: FavoriteWriteResponseSchema } },
    },
    ...WRITE_ERRORS,
  }) as const;

export const setListFavoriteRoute = createRoute({
  method: 'put',
  path: '/workspaces/{workspaceId}/favorites/lists/{listId}',
  tags: TAGS,
  summary: 'Favorite a list',
  description: `${WRITE_NOTE} Favoriting what is already a favorite answers 200 the same way, with no new row. A list that does not exist, is archived or belongs to another workspace returns 404.`,
  security: SESSION_SECURITY,
  request: { params: ListParam, headers: IdempotencyHeader },
  responses: WRITE_RESPONSES('The target, with `favorite: true`.'),
});

export const unsetListFavoriteRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/favorites/lists/{listId}',
  tags: TAGS,
  summary: 'Remove a list from the favorites',
  description: `${WRITE_NOTE} Removing what was not a favorite answers 200 with \`favorite: false\`. A list that does not exist or belongs to another workspace returns 404; an archived one can be unfavorited.`,
  security: SESSION_SECURITY,
  request: { params: ListParam, headers: IdempotencyHeader },
  responses: WRITE_RESPONSES('The target, with `favorite: false`.'),
});

export const setTaskFavoriteRoute = createRoute({
  method: 'put',
  path: '/workspaces/{workspaceId}/favorites/tasks/{task}',
  tags: TAGS,
  summary: 'Favorite a task',
  description:
    `${WRITE_NOTE} Accepts the id (UUID) or the ref (TASK-12). Favoriting what is already a favorite answers 200 the same way, with no new row. ` +
    'An archived task returns 422 `task_archived` on `id`; one that does not exist, is deleted or belongs to another workspace, 404.',
  security: SESSION_SECURITY,
  request: { params: TaskParam, headers: IdempotencyHeader },
  responses: WRITE_RESPONSES('The target, with `favorite: true`; `id` is always the task UUID.'),
});

export const unsetTaskFavoriteRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/favorites/tasks/{task}',
  tags: TAGS,
  summary: 'Remove a task from the favorites',
  description:
    `${WRITE_NOTE} Accepts the id (UUID) or the ref (TASK-12). Removing what was not a favorite answers 200 with \`favorite: false\`. ` +
    'An archived task can be unfavorited; one that does not exist, is deleted or belongs to another workspace, 404.',
  security: SESSION_SECURITY,
  request: { params: TaskParam, headers: IdempotencyHeader },
  responses: WRITE_RESPONSES('The target, with `favorite: false`; `id` is always the task UUID.'),
});

export function listFavoritesHandler(deps: AppDeps): RouteHandler<typeof listFavoritesRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    return c.json(await deps.core.listFavorites(ctx), 200);
  };
}

export function setListFavoriteHandler(deps: AppDeps): RouteHandler<typeof setListFavoriteRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, listId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.setFavorite(ctx, { kind: 'list', id: listId }, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function unsetListFavoriteHandler(deps: AppDeps): RouteHandler<typeof unsetListFavoriteRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, listId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.unsetFavorite(ctx, { kind: 'list', id: listId }, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function setTaskFavoriteHandler(deps: AppDeps): RouteHandler<typeof setTaskFavoriteRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.setFavorite(ctx, { kind: 'task', id: task }, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function unsetTaskFavoriteHandler(deps: AppDeps): RouteHandler<typeof unsetTaskFavoriteRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.unsetFavorite(ctx, { kind: 'task', id: task }, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
