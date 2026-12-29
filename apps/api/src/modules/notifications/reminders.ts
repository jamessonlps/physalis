import { ReminderId, REMINDER_DAYS_BEFORE_MAX } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { DeleteReminderResponseSchema, ListRemindersOutputSchema, ReminderSchema, ReminderTriggerSchema } from './schemas.ts';
import {
  ERROR_RESPONSES,
  executionContext,
  IdempotencyHeader,
  ReplayedHeader,
  SESSION_SECURITY,
  WorkspaceParam,
} from '../../platform/http/route-kit.ts';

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

const TASK = z.string().min(1).max(100).describe('The id (UUID) or the ref (TASK-12) of the task.');

const WRITE_NOTE =
  'Only the person writes reminders (an agent gets 403). Requires the `Idempotency-Key` header: the same key with the same request returns the stored response, ' +
  'with `Idempotency-Replayed: true`; with a different request, 409 with `details.reason: idempotency`.';

export const listRemindersRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/tasks/{task}/reminders',
  tags: ['Reminders and notifications'],
  summary: 'Reminders of a task',
  description:
    'By creation and id, without the removed ones. `fireAt` is when the reminder should notify, in the profile time zone of whoever created it; null when the due date it depends on is missing ' +
    'or when the task is closed (the reminder stays scheduled and returns if it reopens). Only the person (an agent gets 403). An archived task returns 404.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam.extend({ task: TASK }) },
  responses: {
    200: { description: 'The reminders of the task.', content: { 'application/json': { schema: ListRemindersOutputSchema } } },
    ...READ_ERRORS,
  },
});

export const createReminderRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/tasks/{task}/reminders',
  tags: ['Reminders and notifications'],
  summary: 'Schedule a reminder on the task',
  description:
    `${WRITE_NOTE} The trigger is \`before_due\` (calendar days before the due date, from 0 to ${String(REMINDER_DAYS_BEFORE_MAX)}, at the HH:MM time of the profile time zone, ` +
    'with daylight saving time) or `at` (an ISO 8601 instant with a time zone). An instant that already passed returns 422 `in_the_past` on `trigger.at` or `trigger.time`; ' +
    'before-due on a task with no due date, 422 `due_date_required` on `trigger`; an archived task, 422 `task_archived` on `taskId`. ' +
    'It enters the task activity (`add_reminder`); the task revision does not change.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ task: TASK }),
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: ReminderTriggerSchema } } },
  },
  responses: {
    201: { description: 'The scheduled reminder.', content: { 'application/json': { schema: ReminderSchema } } },
    200: {
      description: 'Idempotent replay: the reminder this key already scheduled.',
      headers: ReplayedHeader,
      content: { 'application/json': { schema: ReminderSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const deleteReminderRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/reminders/{reminderId}',
  tags: ['Reminders and notifications'],
  summary: 'Remove a reminder',
  description:
    `${WRITE_NOTE} In any state: the reminder no longer fires, and the notification it already generated stays. A reminder already removed or that does not exist in the workspace returns 404.`,
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam.extend({ reminderId: ReminderId }), headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The id of the removed reminder; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: DeleteReminderResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const retryReminderRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/reminders/{reminderId}/retry',
  tags: ['Reminders and notifications'],
  summary: 'Retry a reminder that failed',
  description:
    `${WRITE_NOTE} Only a \`failed\` reminder (otherwise 422 \`not_failed\` on \`reminderId\`): it goes back to scheduled for now, without the error, and the next tick (within a minute) delivers it.`,
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam.extend({ reminderId: ReminderId }), headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The reminder back to scheduled; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: ReminderSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export function listRemindersHandler(deps: AppDeps): RouteHandler<typeof listRemindersRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    return c.json(await deps.core.listReminders(await executionContext(deps, c, workspaceId), task), 200);
  };
}

export function createReminderHandler(deps: AppDeps): RouteHandler<typeof createReminderRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.createReminder(ctx, task, c.req.valid('json'), c.req.valid('header')['idempotency-key'], deps.clock.now());
    if (!replayed) return c.json(response, 201);
    c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function deleteReminderHandler(deps: AppDeps): RouteHandler<typeof deleteReminderRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, reminderId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.deleteReminder(ctx, reminderId, c.req.valid('header')['idempotency-key'], deps.clock.now());
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function retryReminderHandler(deps: AppDeps): RouteHandler<typeof retryReminderRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, reminderId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.retryReminder(ctx, reminderId, c.req.valid('header')['idempotency-key'], deps.clock.now());
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
