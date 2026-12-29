import {
  CreateTaskLinkInput,
  CreateTaskLinkResponse,
  DeleteTaskLinkResponse,
  LINK_CANDIDATES_MAX,
  LINK_CANDIDATES_QUERY_MAX,
  LinkCandidatesOutput,
  LinkId,
  TaskId,
  TaskLinksOutput,
  type LinkCandidatesInput,
} from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

const TaskLinksOutputSchema = TaskLinksOutput.extend({}).openapi('TaskLinksOutput');
const LinkCandidatesOutputSchema = LinkCandidatesOutput.extend({}).openapi('LinkCandidatesOutput');
const CreateTaskLinkBodySchema = CreateTaskLinkInput.extend({}).openapi('CreateTaskLinkBody');
const TaskLinkSchema = CreateTaskLinkResponse.extend({}).openapi('TaskLink');
const DeleteTaskLinkResponseSchema = DeleteTaskLinkResponse.extend({}).openapi('DeleteTaskLinkResponse');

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
  'Only the person links tasks (an agent gets 403). Requires the `Idempotency-Key` header: the same key with the same request returns the stored response, ' +
  'with `Idempotency-Replayed: true`; with a different request, 409 with `details.reason: idempotency`.';

const TASK_LOCATOR = z.string().min(1).max(100).describe('The id (UUID) or the ref (TASK-12) of the task.');

export const listTaskLinksRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/tasks/{task}/links',
  tags: ['Links'],
  summary: 'Links of a task',
  description:
    'The manual links of the task as seen from it, by creation and id: `blocks` (this one blocks the other), `blocked_by` (this one waits for the other) and `related`. ' +
    'Only links whose other end is a visible task appear: an archived other end disappears and returns when it is restored. ' +
    '`taskId` is the task id, even when the read was by ref. An archived task, a deleted one or one from another workspace returns 404. Also works for an agent.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam.extend({ task: TASK_LOCATOR }) },
  responses: {
    200: { description: 'The links of the task.', content: { 'application/json': { schema: TaskLinksOutputSchema } } },
    ...READ_ERRORS,
  },
});

export const createTaskLinkRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/tasks/{task}/links',
  tags: ['Links'],
  summary: 'Link the task to another',
  description:
    `${WRITE_NOTE} Only accepts the id (UUID) of the task and of the other, never the ref. \`relation\` is from the point of view of the route task: ` +
    '`blocks` (this one blocks the other), `blocked_by` (this one waits for the other) or `related` (an unordered pair). 422 errors, all writing nothing: ' +
    '`task_archived` on `path.taskId`; `self_link`, `links_limit` (200 links per task, or more than 5000 tasks in the blocking chain), ' +
    '`already_linked` (the same pair and the same type; for `related` it applies in both directions), `opposite_link` (`blocks` when the pair already blocks in the opposite direction) ' +
    'and `would_cycle` (a `blocks` that would make a task wait for itself, directly or transitively, archived ones included) on `body.otherTaskId`. ' +
    'The other task being nonexistent, archived, deleted, from another workspace or not a task returns 404. `related` and `blocks` can coexist on the same pair. ' +
    'The link enters the activity of both tasks; their revision does not change.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ task: TaskId.describe('The id (UUID) of the task; the ref is not accepted on writes.') }),
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: CreateTaskLinkBodySchema } } },
  },
  responses: {
    201: { description: 'The created link, seen from the route task.', content: { 'application/json': { schema: TaskLinkSchema } } },
    200: {
      description: 'Idempotent replay: the link this key already created.',
      headers: z.object({ 'Idempotency-Replayed': z.literal('true') }),
      content: { 'application/json': { schema: TaskLinkSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const deleteTaskLinkRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/tasks/{task}/links/{linkId}',
  tags: ['Links'],
  summary: 'Remove a link of the task',
  description:
    `${WRITE_NOTE} The link must be manual and have the route task at one end; otherwise 404. An archived task returns 422 \`task_archived\` on \`path.taskId\` ` +
    '(an archived other end does not prevent it). The removal enters the activity of both tasks; their revision does not change.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ task: TaskId.describe('The id (UUID) of the task; the ref is not accepted on writes.'), linkId: LinkId }),
    headers: IdempotencyHeader,
  },
  responses: {
    200: {
      description: 'The id of the removed link; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: DeleteTaskLinkResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const listLinkCandidatesRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/tasks/{task}/link-candidates',
  tags: ['Links'],
  summary: 'Tasks the task can link to',
  description:
    `The visible tasks of the workspace (neither archived nor deleted), except itself, from the most recently updated to the oldest (and id), up to ${String(LINK_CANDIDATES_MAX)}. ` +
    '`q` matches a piece of the title, ignoring case, or the exact ref. Tasks already linked stay in the list (whoever displays it marks them). ' +
    'An archived task, a deleted one or one from another workspace returns 404. Also works for an agent.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ task: TASK_LOCATOR }),
    query: z.object({
      q: z.string().min(1).max(LINK_CANDIDATES_QUERY_MAX).optional().describe('A piece of the title or the exact ref.'),
      limit: z.coerce
        .number()
        .int()
        .min(1)
        .max(LINK_CANDIDATES_MAX)
        .optional()
        .describe(`How many candidates, from 1 to ${String(LINK_CANDIDATES_MAX)} (default 100).`),
    }),
  },
  responses: {
    200: { description: 'The candidates.', content: { 'application/json': { schema: LinkCandidatesOutputSchema } } },
    ...READ_ERRORS,
  },
});

export function listTaskLinksHandler(deps: AppDeps): RouteHandler<typeof listTaskLinksRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    return c.json(await deps.core.listTaskLinks(await executionContext(deps, c, workspaceId), task), 200);
  };
}

export function createTaskLinkHandler(deps: AppDeps): RouteHandler<typeof createTaskLinkRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.createTaskLink(ctx, task, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (!replayed) return c.json(response, 201);
    c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function deleteTaskLinkHandler(deps: AppDeps): RouteHandler<typeof deleteTaskLinkRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task, linkId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.deleteTaskLink(ctx, task, linkId, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function listLinkCandidatesHandler(deps: AppDeps): RouteHandler<typeof listLinkCandidatesRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const { q, limit } = c.req.valid('query');
    const input: LinkCandidatesInput = { ...(q === undefined ? {} : { q }), ...(limit === undefined ? {} : { limit }) };
    return c.json(await deps.core.listLinkCandidates(await executionContext(deps, c, workspaceId), task, input), 200);
  };
}
