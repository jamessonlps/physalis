import { CURSOR_MAX_LENGTH, DOC_VERSION_PAGE_SIZE, DocOperationId, DocVersionCompare, DocVersionId } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';
import { LOCATOR } from './archive.ts';
import { DocRestoreOutcomeSchema, DocVersionOutputSchema, ListDocVersionsOutputSchema, RestoreDocVersionBodySchema, RestoreDocVersionResponseSchema } from './schemas.ts';

const VERSION_ID = DocVersionId.describe('The id of the version (UUID), as the list gives it.');
const OPERATION_ID = DocOperationId.describe('The `operationId` the restore answered with.');

export const listDocVersionsRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/docs/{doc}/versions',
  tags: ['Docs'],
  summary: 'A page of the versions of a doc',
  description:
    'Newest to oldest (by `seq`), up to `limit` per page (1 to 50, 50 by default), with the authors, where each version came from (`origin`: the agent session, the Brain conversation only for its author, the restored version, or none), ' +
    'the block summary against the previous version, and `current` (the last version). The collaboration server writes the versions: the person typing (one version per 10 minutes of editing), ' +
    'each agent, Brain, restore or session undo operation (the `undo` way, whose `origin` is the undone session), and a first version the first time the doc is opened. `nextCursor` is only valid for the same doc (another one returns 422) and goes on with any `limit`. ' +
    'A doc that does not exist, is archived, is in the Trash, is outside the token root or belongs to another workspace returns 404.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ doc: LOCATOR }),
    query: z.object({
      cursor: z.string().min(1).max(CURSOR_MAX_LENGTH).optional().describe('The `nextCursor` of the previous page, uninterpreted.'),
      limit: z.coerce.number().int().min(1).max(DOC_VERSION_PAGE_SIZE).optional().describe('How many versions the page brings (1 to 50, 50 by default).'),
    }),
  },
  responses: {
    200: { description: 'The page of versions.', content: { 'application/json': { schema: ListDocVersionsOutputSchema } } },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    422: ERROR_RESPONSES.validation,
    500: ERROR_RESPONSES.internal,
  },
});

export const readDocVersionRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/docs/{doc}/versions/{versionId}',
  tags: ['Docs'],
  summary: 'One version of a doc, with its comparison',
  description:
    'The Markdown and the top-level blocks of the version, and the passages that differ (`hunks`, each with the blocks of both sides): `compare=previous` (the default) against the previous version that still exists ' +
    '(the first one compares with nothing: everything is added), `compare=current` against the current version (each passage id starting with `c:` can be restored alone). ' +
    'A version of another doc, like a doc that cannot be read, returns 404; a `compare` outside the list or a malformed `versionId` returns 422.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ doc: LOCATOR, versionId: VERSION_ID }),
    query: z.object({ compare: DocVersionCompare.optional().describe('`previous` (default) or `current`.') }),
  },
  responses: {
    200: { description: 'The version and its comparison.', content: { 'application/json': { schema: DocVersionOutputSchema } } },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    422: ERROR_RESPONSES.validation,
    500: ERROR_RESPONSES.internal,
  },
});

export const restoreDocVersionRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/docs/{doc}/versions/{versionId}/restore',
  tags: ['Docs'],
  summary: 'Restore a version of a doc',
  description:
    'Puts the version back as the text of the doc, whole (without `hunks`) or only some passages of its comparison with the current version (`hunks`, ids starting with `c:`). ' +
    'It is asynchronous: the answer is `queued` with the `operationId`, the collaboration server applies it to the open tabs and creates a new version (via `restore`); the current version stays in the history. ' +
    '`GET .../restores/{operationId}` says how it ended (a passage the person changed in the meantime fails whole with `changed_after`). ' +
    '`baseVersionId` is the current version the person compared with: when another version came in the meantime, or it is not the current version of this doc, the answer is 409 with `details.reason: revision`, ' +
    'and so is a passage id that is no longer in the comparison. A version equal to the current one returns 422 `unchanged` on `versionId`. A version of another doc returns 404, like a doc that cannot be read. ' +
    'Only the person restores (an agent gets 403; the MCP token, 401). Requires the `Idempotency-Key` header: the same key with the same request returns the previous response, with `Idempotency-Replayed: true`; ' +
    'with a different request, 409 with `details.reason: idempotency`.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ doc: LOCATOR, versionId: VERSION_ID }),
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: RestoreDocVersionBodySchema } } },
  },
  responses: {
    200: {
      description: 'The restore is in the queue; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: z.object({ 'Idempotency-Replayed': z.literal('true').optional() }),
      content: { 'application/json': { schema: RestoreDocVersionResponseSchema } },
    },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    409: ERROR_RESPONSES.conflict,
    413: ERROR_RESPONSES.payloadTooLarge,
    415: ERROR_RESPONSES.unsupportedMediaType,
    422: ERROR_RESPONSES.validation,
    500: ERROR_RESPONSES.internal,
  },
});

export const readDocRestoreRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/docs/{doc}/restores/{operationId}',
  tags: ['Docs'],
  summary: 'How a restore of a doc version ended',
  description:
    '`pending` while the collaboration server has not applied it; `applied`, with the version it created (`versionId`, null when nothing changed) and the one right before it (`previousVersionId`, what an undo restores); ' +
    'or `failed`, with the code (`changed_after`, `too_big`, `doc_not_found`, `apply_failed`). An operation that is not a restore of this doc returns 404.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam.extend({ doc: LOCATOR, operationId: OPERATION_ID }) },
  responses: {
    200: { description: 'How the restore ended.', content: { 'application/json': { schema: DocRestoreOutcomeSchema } } },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    422: ERROR_RESPONSES.validation,
    500: ERROR_RESPONSES.internal,
  },
});

export function listDocVersionsHandler(deps: AppDeps): RouteHandler<typeof listDocVersionsRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, doc } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { cursor, limit } = c.req.valid('query');
    return c.json(await deps.core.listDocVersions(ctx, doc, { ...(cursor === undefined ? {} : { cursor }), ...(limit === undefined ? {} : { limit }) }), 200);
  };
}

export function readDocVersionHandler(deps: AppDeps): RouteHandler<typeof readDocVersionRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, doc, versionId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { compare } = c.req.valid('query');
    return c.json(await deps.core.readDocVersion(ctx, doc, versionId, compare === undefined ? {} : { compare }), 200);
  };
}

export function restoreDocVersionHandler(deps: AppDeps): RouteHandler<typeof restoreDocVersionRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, doc, versionId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.restoreDocVersion(ctx, doc, versionId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function readDocRestoreHandler(deps: AppDeps): RouteHandler<typeof readDocRestoreRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, doc, operationId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    return c.json(await deps.core.readDocRestore(ctx, doc, operationId), 200);
  };
}
