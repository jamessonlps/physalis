import { PULL_REQUEST_URL_MAX, PullRequestId, TASK_PULL_REQUESTS_MAX, TaskId } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, ReplayedHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';
import { ErrorResponseSchema } from '../../platform/http/schemas.ts';
import {
  GithubCredentialWriteSchema,
  GithubSettingsSchema,
  LinkPullRequestBodySchema,
  SetGithubCredentialBodySchema,
  TaskPullRequestSchema,
  TaskPullRequestsSchema,
  UnlinkPullRequestResponseSchema,
} from './schemas.ts';

const TAGS = ['GitHub'];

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

const BODILESS_WRITE_ERRORS = {
  ...READ_ERRORS,
  409: ERROR_RESPONSES.idempotencyConflict,
  413: ERROR_RESPONSES.payloadTooLarge,
} as const;

const IDEMPOTENCY_NOTE =
  'Requires the `Idempotency-Key` header: the same key with the same request returns the stored response, with `Idempotency-Replayed: true`; ' +
  'with a different request, 409 with `details.reason: idempotency`.';

const SECRETS_UNAVAILABLE_RESPONSE = {
  description:
    'The secrets key (`SECRETS_KEY`) is not configured on the server: `code` is `unavailable` and `details.issues[0].code` is `secrets_unavailable`. ' +
    'Nothing was written; removing the token still works.',
  content: { 'application/json': { schema: ErrorResponseSchema } },
} as const;

const SYNC_NOTE =
  'Only the worker talks to GitHub: a linked pull request starts in `sync.state` `pending` (title and state null) and the worker reads it within seconds, ' +
  'then again every 5 minutes while open or draft, every hour while closed and never once merged; a failed read (`no_access`, `error`) is retried after 30 minutes. ' +
  'Without a usable token the state is `no_token` (none, or one the server cannot open) or `token_rejected`, keeping the last snapshot. ' +
  'Each change reaches the screens by the `github` event of `GET /events`, with the id of the task.';

export const readGithubSettingsRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/github',
  tags: TAGS,
  summary: 'GitHub settings of the workspace',
  description:
    'Whether the server has the secrets key and the state of the workspace token: `missing`, `pending` (saved, the worker has not checked it yet), `ok` (with the GitHub account in `login`), ' +
    '`rejected` (GitHub refused it) or `unreadable` (saved with another secrets key, or the server has none). The token itself is never returned.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam },
  responses: {
    200: { description: 'The GitHub settings.', content: { 'application/json': { schema: GithubSettingsSchema } } },
    ...READ_ERRORS,
  },
});

export const setGithubCredentialRoute = createRoute({
  method: 'put',
  path: '/workspaces/{workspaceId}/github/credential',
  tags: TAGS,
  summary: 'Save the GitHub token of the workspace',
  description:
    'Only the person saves it (an agent gets 403). A personal access token (fine-grained, with read access to the pull requests of the chosen repositories, or classic with `repo`): ' +
    'printable text without spaces, up to 1024 characters (`invalid_token` on `token`). It is encrypted with the secrets key, replaces the previous one and goes to `pending` until the worker checks it ' +
    'with GitHub. The response, the `set_github_credential` activity, the idempotency record and the logs never carry it. ' +
    `${IDEMPOTENCY_NOTE} Without the secrets key on the server, 503.`,
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: SetGithubCredentialBodySchema } } },
  },
  responses: {
    200: {
      description: 'When it was saved; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: ReplayedHeader.partial(),
      content: { 'application/json': { schema: GithubCredentialWriteSchema } },
    },
    ...WRITE_ERRORS,
    503: SECRETS_UNAVAILABLE_RESPONSE,
  },
});

export const removeGithubCredentialRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/github/credential',
  tags: TAGS,
  summary: 'Remove the GitHub token of the workspace',
  description:
    'Only the person removes it (an agent gets 403); works without the secrets key. The linked pull requests keep their last snapshot; the removal enqueues the worker\'s round, ' +
    'which marks the ones not merged `no_token` within seconds. ' +
    `Removing what does not exist answers 200 with no activity; the removal writes \`remove_github_credential\`. ${IDEMPOTENCY_NOTE}`,
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam, headers: IdempotencyHeader },
  responses: {
    200: {
      description: '`setAt` null; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: ReplayedHeader.partial(),
      content: { 'application/json': { schema: GithubCredentialWriteSchema } },
    },
    ...BODILESS_WRITE_ERRORS,
  },
});

export const listTaskPullRequestsRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/tasks/{task}/pull-requests',
  tags: TAGS,
  summary: 'Pull requests of a task',
  description:
    `The GitHub pull requests linked to the task, by link date, with the last snapshot read from GitHub (title, state \`draft\`, \`open\`, \`merged\` or \`closed\`, author and merge date). ${SYNC_NOTE} ` +
    '`taskId` is the task id, even when the read was by ref. An archived task, a deleted one or one from another workspace returns 404.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam.extend({ task: z.string().min(1).max(100).describe('The id (UUID) or the ref (TASK-12) of the task.') }) },
  responses: {
    200: { description: 'The pull requests of the task.', content: { 'application/json': { schema: TaskPullRequestsSchema } } },
    ...READ_ERRORS,
  },
});

export const linkPullRequestRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/tasks/{task}/pull-requests',
  tags: TAGS,
  summary: 'Link a GitHub pull request to the task',
  description:
    `Only the person links (an agent gets 403). \`url\` is the link of the pull request (\`https://github.com/owner/repo/pull/123\`, with anything after the number, up to ${String(PULL_REQUEST_URL_MAX)} characters) ` +
    'or `owner/repo#123`. The pull request is not looked up here: it may be from any repository the token reaches, and one it does not reach becomes `no_access`. ' +
    `422 errors, all writing nothing: \`task_archived\` on \`taskId\`; \`invalid_pull_request_url\`, \`already_linked\` (the same repository and number, in any case) and ` +
    `\`pull_requests_limit\` (${String(TASK_PULL_REQUESTS_MAX)} per task) on \`url\`. The link enters the activity of the task as \`link_pull_request\`; the task revision does not change. ` +
    `${SYNC_NOTE} ${IDEMPOTENCY_NOTE}`,
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ task: TaskId.describe('The id (UUID) of the task; the ref is not accepted on writes.') }),
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: LinkPullRequestBodySchema } } },
  },
  responses: {
    201: { description: 'The linked pull request, in `pending`.', content: { 'application/json': { schema: TaskPullRequestSchema } } },
    200: {
      description: 'Idempotent replay: the pull request this key already linked.',
      headers: ReplayedHeader,
      content: { 'application/json': { schema: TaskPullRequestSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const unlinkPullRequestRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/tasks/{task}/pull-requests/{pullRequestId}',
  tags: TAGS,
  summary: 'Unlink a pull request from the task',
  description:
    'Only the person unlinks (an agent gets 403). A pull request that is not linked to this task returns 404; an archived task, 422 `task_archived` on `taskId`. ' +
    `The removal enters the activity of the task as \`unlink_pull_request\`; the task revision does not change. ${IDEMPOTENCY_NOTE}`,
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ task: TaskId.describe('The id (UUID) of the task; the ref is not accepted on writes.'), pullRequestId: PullRequestId }),
    headers: IdempotencyHeader,
  },
  responses: {
    200: {
      description: 'The id of the unlinked pull request; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: ReplayedHeader.partial(),
      content: { 'application/json': { schema: UnlinkPullRequestResponseSchema } },
    },
    ...BODILESS_WRITE_ERRORS,
  },
});

export function readGithubSettingsHandler(deps: AppDeps): RouteHandler<typeof readGithubSettingsRoute, AppEnv> {
  return async (c) => {
    const { workspaceId } = c.req.valid('param');
    return c.json(await deps.core.readGithubSettings(await executionContext(deps, c, workspaceId)), 200);
  };
}

export function setGithubCredentialHandler(deps: AppDeps): RouteHandler<typeof setGithubCredentialRoute, AppEnv> {
  return async (c) => {
    const { workspaceId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.setGithubCredential(ctx, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function removeGithubCredentialHandler(deps: AppDeps): RouteHandler<typeof removeGithubCredentialRoute, AppEnv> {
  return async (c) => {
    const { workspaceId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.removeGithubCredential(ctx, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function listTaskPullRequestsHandler(deps: AppDeps): RouteHandler<typeof listTaskPullRequestsRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    return c.json(await deps.core.listTaskPullRequests(await executionContext(deps, c, workspaceId), task), 200);
  };
}

export function linkPullRequestHandler(deps: AppDeps): RouteHandler<typeof linkPullRequestRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.linkPullRequest(ctx, task, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (!replayed) return c.json(response, 201);
    c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function unlinkPullRequestHandler(deps: AppDeps): RouteHandler<typeof unlinkPullRequestRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task, pullRequestId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.unlinkPullRequest(ctx, task, pullRequestId, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
