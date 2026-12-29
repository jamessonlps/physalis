import { CURSOR_MAX_LENGTH, ListArchivedDocsInput, PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';
import { ArchiveDocResponseSchema, RestoreDocResponseSchema, ListArchivedDocsOutputSchema } from './schemas.ts';

export const LOCATOR = z.string().min(1).max(100).describe('The id (UUID) or the ref (DOC-12, in any case) of the doc.');

export const archiveDocRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/docs/{doc}/archive',
  tags: ['Docs'],
  summary: 'Archive a doc',
  description:
    'Takes the doc out of the lists, the sidebar, the searches, the chat, the MCP and the editor, and puts it in "Archived" › Docs, from where `POST .../docs/{doc}/restore` brings it back. ' +
    'It has no body and no expected revision (the collaboration server writes the doc all the time): the doc comes by id or by ref, the text stays as it was and the revision goes up by 1. ' +
    'The tabs with the doc open stop editing: the collaboration server closes them. ' +
    'A doc that does not exist, is in the Trash, or belongs to another workspace or type returns 404; an already archived doc returns 422 `doc_archived` on `doc`; text that is neither an id nor a ref returns 422 `invalid_locator` on `doc`. ' +
    'Only the person archives (an agent gets 403; the MCP token, 401). Requires the `Idempotency-Key` header: the same key with the same request returns the previous response, with `Idempotency-Replayed: true`; ' +
    'with a different request, 409 with `details.reason: idempotency`.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam.extend({ doc: LOCATOR }), headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The archived doc (id, ref, the new revision and the archiving instant); with `Idempotency-Replayed: true` when the request is a replay.',
      headers: z.object({ 'Idempotency-Replayed': z.literal('true').optional() }),
      content: { 'application/json': { schema: ArchiveDocResponseSchema } },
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

export const restoreDocRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/docs/{doc}/restore',
  tags: ['Docs'],
  summary: 'Restore an archived doc',
  description:
    'Gives the archived doc back to the lists, the sidebar, the searches and the editor (the person archives a doc, and the session undo archives the doc the session created). It has no body: the doc comes by id or by ref. ' +
    'The text and the projection stay as they were; the doc goes back to the place it left, and the revision goes up by 1. ' +
    'A doc that does not exist, was deleted, or belongs to another workspace or type returns 404; a doc that is not archived returns 422 `not_archived` on `doc`; ' +
    'a doc whose space, folder or list is archived returns 422 `location_archived` on `doc` (restoring it would leave it invisible); text that is neither an id nor a ref returns 422 `invalid_locator` on `doc`. ' +
    'Only the person restores (an agent gets 403). Requires the `Idempotency-Key` header: the same key with the same request returns the previous response, with `Idempotency-Replayed: true`; ' +
    'with a different request, 409 with `details.reason: idempotency`.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam.extend({ doc: LOCATOR }), headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The restored doc (id, ref and the new revision); with `Idempotency-Replayed: true` when the request is a replay.',
      headers: z.object({ 'Idempotency-Replayed': z.literal('true').optional() }),
      content: { 'application/json': { schema: RestoreDocResponseSchema } },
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

export const listArchivedDocsRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/archived-docs',
  tags: ['Docs'],
  summary: 'A page of the archived docs',
  description:
    'Most recent to oldest (archive instant and id), with the place the doc left, when it was archived and by whom (who archived it or the author of the undo, or the doc author with no record). ' +
    'Archived and non-deleted docs are included, without the text. `q` matches the exact ref or a piece of the title, without accents and ignoring case; ' +
    '`total` counts all archived docs, regardless of the search. Cursor pagination: the `nextCursor` is only valid for the same `q` (another one returns 422 `cursor_query_mismatch` on `query.cursor`).',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    query: z.object({
      q: ListArchivedDocsInput.shape.q.describe('The ref (ignoring case) or a piece of the title (without accents and ignoring case).'),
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
    200: { description: 'The page of archived docs.', content: { 'application/json': { schema: ListArchivedDocsOutputSchema } } },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    422: ERROR_RESPONSES.validation,
    500: ERROR_RESPONSES.internal,
  },
});

export function archiveDocHandler(deps: AppDeps): RouteHandler<typeof archiveDocRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, doc } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.archiveDoc(ctx, doc, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function restoreDocHandler(deps: AppDeps): RouteHandler<typeof restoreDocRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, doc } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.restoreDoc(ctx, doc, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function listArchivedDocsHandler(deps: AppDeps): RouteHandler<typeof listArchivedDocsRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { q, cursor, limit } = c.req.valid('query');
    const input: ListArchivedDocsInput = {
      ...(q === undefined ? {} : { q }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    };
    return c.json(await deps.core.listArchivedDocs(ctx, input), 200);
  };
}
