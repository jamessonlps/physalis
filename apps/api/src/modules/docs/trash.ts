import { TRASH_RETENTION_DAYS } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';
import { LOCATOR } from './archive.ts';
import { DeleteDocResponseSchema, PurgeTrashedDocResponseSchema, RestoreDocFromTrashResponseSchema } from './schemas.ts';

const DocParam = WorkspaceParam.extend({ doc: LOCATOR });

const IDEMPOTENT =
  'Requires the `Idempotency-Key` header: the same key with the same request returns the previous response, with `Idempotency-Replayed: true`; ' +
  'with a different request, 409 with `details.reason: idempotency`.';

const REPLAYED_HEADER = z.object({ 'Idempotency-Replayed': z.literal('true').optional() });

const ONLY_PERSON = 'Only the person (an agent gets 403; the MCP token, 401).';

const WRITE_ERRORS = {
  401: ERROR_RESPONSES.unauthenticated,
  403: ERROR_RESPONSES.forbidden,
  404: ERROR_RESPONSES.notFound,
  409: ERROR_RESPONSES.idempotencyConflict,
  413: ERROR_RESPONSES.payloadTooLarge,
  422: ERROR_RESPONSES.validation,
  500: ERROR_RESPONSES.internal,
} as const;

export const deleteDocRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/docs/{doc}',
  tags: ['Trash'],
  summary: 'Send the doc to the Trash',
  description:
    `Marks the doc as deleted (an archived one too, which comes back archived) and takes it to the "Trash", where it stays ${String(TRASH_RETENTION_DAYS)} days and can be restored. ` +
    'The doc comes by id or by ref; it gets the deletion instant and the actor who deleted, the revision goes up by 1 and the activity records it. The tabs with the doc open stop editing. ' +
    'A doc that does not exist, is already in the Trash or belongs to another workspace returns 404; text that is neither an id nor a ref returns 422 `invalid_locator` on `doc`. ' +
    `${ONLY_PERSON} ${IDEMPOTENT}`,
  security: SESSION_SECURITY,
  request: { params: DocParam, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The doc that went to the Trash (id, ref, the new revision and `deletedAt`); with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED_HEADER,
      content: { 'application/json': { schema: DeleteDocResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const restoreDocFromTrashRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/docs/{doc}/restore-from-trash',
  tags: ['Trash'],
  summary: 'Restore a doc from the Trash',
  description:
    'Brings the doc back from the Trash to the place it left, with the text intact; the archiving stays as it was (a doc deleted while archived goes back to "Archived"); the revision goes up by 1. No body. ' +
    'A doc that does not exist (also one already deleted for good) or belongs to another workspace returns 404. 422 on `doc`: `not_in_trash` (the doc is active, or archived without being deleted, or is past the ' +
    `${String(TRASH_RETENTION_DAYS)} days) and \`location_archived\` (its space, folder or list is archived). ${ONLY_PERSON} ${IDEMPOTENT}`,
  security: SESSION_SECURITY,
  request: { params: DocParam, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The restored doc (id, ref and the new revision); with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED_HEADER,
      content: { 'application/json': { schema: RestoreDocFromTrashResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const purgeTrashedDocRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/trash/docs/{doc}',
  tags: ['Trash'],
  summary: 'Permanently delete a doc from the Trash',
  description:
    'Deletes for good the doc that is already in the Trash (one past the 30 days that the purge has not deleted yet counts) and what depends on it (the text, the links, the chunks and vectors, the favorites); ' +
    'the attachments become orphans for the file cleanup. One permanent-deletion activity is left, with only the ref. It cannot be undone. ' +
    'A doc that does not exist (also one already deleted for good) or belongs to another workspace returns 404; a doc that is not in the Trash returns 422 `not_in_trash` on `doc`. ' +
    `${ONLY_PERSON} ${IDEMPOTENT}`,
  security: SESSION_SECURITY,
  request: { params: DocParam, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The deleted doc, with only the id and the ref; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED_HEADER,
      content: { 'application/json': { schema: PurgeTrashedDocResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export function deleteDocHandler(deps: AppDeps): RouteHandler<typeof deleteDocRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, doc } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.deleteDoc(ctx, doc, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function restoreDocFromTrashHandler(deps: AppDeps): RouteHandler<typeof restoreDocFromTrashRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, doc } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.restoreDocFromTrash(ctx, doc, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function purgeTrashedDocHandler(deps: AppDeps): RouteHandler<typeof purgeTrashedDocRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, doc } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.purgeTrashedDoc(ctx, doc, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
