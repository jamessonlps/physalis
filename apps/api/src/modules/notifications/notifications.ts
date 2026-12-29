import { CURSOR_MAX_LENGTH, NotificationId, NOTIFICATIONS_LIMIT_DEFAULT, NOTIFICATIONS_LIMIT_MAX } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { ListNotificationsOutputSchema, MarkNotificationsReadResponseSchema, UnreadCountOutputSchema } from './schemas.ts';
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

const Limit = z.coerce
  .number()
  .int()
  .min(1)
  .max(NOTIFICATIONS_LIMIT_MAX)
  .describe(`Items per page, from 1 to ${String(NOTIFICATIONS_LIMIT_MAX)} (default ${String(NOTIFICATIONS_LIMIT_DEFAULT)}).`);
const CursorParam = z.string().min(1).max(CURSOR_MAX_LENGTH).describe('The `nextCursor` of the previous page, uninterpreted.');

const MARK_NOTE =
  'Only the person (an agent gets 403). Requires the `Idempotency-Key` header: the same key with the same request returns the stored response, with `Idempotency-Replayed: true`. ' +
  '`marked` counts only the notifications that changed to read; repeating changes nothing.';

const MARKED = {
  description: 'How many changed to read; with `Idempotency-Replayed: true` when the request is a replay.',
  headers: REPLAYED,
  content: { 'application/json': { schema: MarkNotificationsReadResponseSchema } },
};

export const listNotificationsRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/notifications',
  tags: ['Reminders and notifications'],
  summary: 'Notifications of the person',
  description:
    'The reminders that fired for the person, from the most recent send to the oldest, with the task. The notification of an archived task does not appear (and comes back if it is restored). ' +
    'Cursor pagination: a tampered cursor returns 422 on `cursor`. They are kept for 90 days. Only the person (an agent gets 403).',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam, query: z.object({ cursor: CursorParam.optional(), limit: Limit.optional() }) },
  responses: {
    200: { description: 'The page of notifications.', content: { 'application/json': { schema: ListNotificationsOutputSchema } } },
    ...READ_ERRORS,
  },
});

export const unreadCountRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/notifications/unread-count',
  tags: ['Reminders and notifications'],
  summary: 'How many unread notifications',
  description: 'The same filter as the list: the person\'s, for tasks that are neither archived nor deleted. Only the person (an agent gets 403).',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam },
  responses: {
    200: { description: 'The count.', content: { 'application/json': { schema: UnreadCountOutputSchema } } },
    ...READ_ERRORS,
  },
});

export const markAllNotificationsReadRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/notifications/read-all',
  tags: ['Reminders and notifications'],
  summary: 'Mark all the notifications as read',
  description: `${MARK_NOTE} Marks the ones the list shows.`,
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam, headers: IdempotencyHeader },
  responses: { 200: MARKED, ...WRITE_ERRORS },
});

export const markNotificationReadRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/notifications/{notificationId}/read',
  tags: ['Reminders and notifications'],
  summary: 'Mark one notification as read',
  description: `${MARK_NOTE} A notification the person does not see in the list (from another person, from another workspace, for an archived task) returns 404.`,
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam.extend({ notificationId: NotificationId }), headers: IdempotencyHeader },
  responses: { 200: MARKED, ...WRITE_ERRORS },
});

export const markTaskNotificationsReadRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/tasks/{task}/notifications/read',
  tags: ['Reminders and notifications'],
  summary: 'Mark the notifications of a task as read',
  description: `${MARK_NOTE} It is what opening the task does: marks all its unread ones. Accepts the id (UUID) or the ref (TASK-12). An archived task returns 404.`,
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ task: z.string().min(1).max(100).describe('The id (UUID) or the ref (TASK-12) of the task.') }),
    headers: IdempotencyHeader,
  },
  responses: { 200: MARKED, ...WRITE_ERRORS },
});

export function listNotificationsHandler(deps: AppDeps): RouteHandler<typeof listNotificationsRoute, AppEnv> {
  return async (c) => {
    const { cursor, limit } = c.req.valid('query');
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const page = { ...(cursor === undefined ? {} : { cursor }), ...(limit === undefined ? {} : { limit }) };
    return c.json(await deps.core.listNotifications(ctx, page), 200);
  };
}

export function unreadCountHandler(deps: AppDeps): RouteHandler<typeof unreadCountRoute, AppEnv> {
  return async (c) => c.json(await deps.core.countUnreadNotifications(await executionContext(deps, c, c.req.valid('param').workspaceId)), 200);
}

export function markAllNotificationsReadHandler(deps: AppDeps): RouteHandler<typeof markAllNotificationsReadRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { response, replayed } = await deps.core.markAllNotificationsRead(ctx, c.req.valid('header')['idempotency-key'], deps.clock.now());
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function markNotificationReadHandler(deps: AppDeps): RouteHandler<typeof markNotificationReadRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, notificationId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.markNotificationRead(ctx, notificationId, c.req.valid('header')['idempotency-key'], deps.clock.now());
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function markTaskNotificationsReadHandler(deps: AppDeps): RouteHandler<typeof markTaskNotificationsReadRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.markTaskNotificationsRead(ctx, task, c.req.valid('header')['idempotency-key'], deps.clock.now());
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
