import { CommentId, CURSOR_MAX_LENGTH, PAGE_LIMIT_MAX } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { CommentSchema, CreateCommentBodySchema, DeleteCommentResponseSchema, ListCommentsOutputSchema, UpdateCommentBodySchema } from './schemas.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

const Cursor = z.string().min(1).max(CURSOR_MAX_LENGTH).describe('The `nextCursor` of the previous page, uninterpreted.');
const Limit = z.coerce.number().int().min(1).max(PAGE_LIMIT_MAX).describe(`Items per page, from 1 to ${String(PAGE_LIMIT_MAX)} (default 50).`);
const TaskParam = WorkspaceParam.extend({ task: z.string().min(1).max(100).describe('The id (UUID) or the ref (TASK-12) of the task.') });
const CommentParam = TaskParam.extend({ commentId: CommentId });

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
  'Only the person writes comments (an agent gets 403). Requires the `Idempotency-Key` header: the same key with the same request returns the stored response, ' +
  'with `Idempotency-Replayed: true`; with a different request, 409 with `details.reason: idempotency`. Accepts the task id (UUID) or ref (TASK-12). ' +
  'A comment does not change the task revision. An archived task returns 422 `task_archived`; a deleted one or one from another workspace, 404. ' +
  'The text is stored as it came (Markdown): whoever displays it is the one that renders it safely.';

export const listCommentsRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/tasks/{task}/comments',
  tags: ['Comments'],
  summary: 'Comments of a task',
  description:
    'Oldest to newest, without the deleted ones. Cursor pagination: the `nextCursor` is only valid for the comments of this task. An archived task returns 404.',
  security: SESSION_SECURITY,
  request: { params: TaskParam, query: z.object({ cursor: Cursor.optional(), limit: Limit.optional() }) },
  responses: {
    200: { description: 'The page of comments.', content: { 'application/json': { schema: ListCommentsOutputSchema } } },
    ...READ_ERRORS,
  },
});

export const createCommentRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/tasks/{task}/comments',
  tags: ['Comments'],
  summary: 'Comment on a task',
  description: `${WRITE_NOTE} The text has 1 to 50,000 characters and cannot be only spaces (422 on \`body.bodyMd\`).`,
  security: SESSION_SECURITY,
  request: {
    params: TaskParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: CreateCommentBodySchema } } },
  },
  responses: {
    201: { description: 'The created comment.', content: { 'application/json': { schema: CommentSchema } } },
    200: {
      description: 'Idempotent replay: the comment this key already created, as it was the first time.',
      headers: z.object({ 'Idempotency-Replayed': z.literal('true') }),
      content: { 'application/json': { schema: CommentSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const updateCommentRoute = createRoute({
  method: 'patch',
  path: '/workspaces/{workspaceId}/tasks/{task}/comments/{commentId}',
  tags: ['Comments'],
  summary: 'Edit your own comment',
  description:
    `${WRITE_NOTE} Only the author edits (another person's comment or an agent's returns 403). A comment that does not exist, belongs to another task or was already deleted returns 404. ` +
    'Text equal to the current one writes nothing. The edit sets `editedAt`.',
  security: SESSION_SECURITY,
  request: {
    params: CommentParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: UpdateCommentBodySchema } } },
  },
  responses: {
    200: {
      description: 'The comment as it ended up; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: CommentSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const deleteCommentRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/tasks/{task}/comments/{commentId}',
  tags: ['Comments'],
  summary: 'Delete your own comment',
  description: `${WRITE_NOTE} Only the author deletes. Deleting is logical: the comment disappears from the reads; deleting again (or editing) returns 404.`,
  security: SESSION_SECURITY,
  request: { params: CommentParam, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The id of the deleted comment; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: DeleteCommentResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export function listCommentsHandler(deps: AppDeps): RouteHandler<typeof listCommentsRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const { cursor, limit } = c.req.valid('query');
    const ctx = await executionContext(deps, c, workspaceId);
    const page = { ...(cursor === undefined ? {} : { cursor }), ...(limit === undefined ? {} : { limit }) };
    return c.json(await deps.core.listComments(ctx, task, page), 200);
  };
}

export function createCommentHandler(deps: AppDeps): RouteHandler<typeof createCommentRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.addComment(ctx, task, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (!replayed) return c.json(response, 201);
    c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function updateCommentHandler(deps: AppDeps): RouteHandler<typeof updateCommentRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task, commentId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.editComment(ctx, task, commentId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function deleteCommentHandler(deps: AppDeps): RouteHandler<typeof deleteCommentRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task, commentId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.deleteComment(ctx, task, commentId, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
