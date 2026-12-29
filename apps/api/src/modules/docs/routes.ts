import { CURSOR_MAX_LENGTH, FolderId, ListId, PAGE_LIMIT_MAX, SpaceId, type ListDocsInput } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import {
  CreateDocInputSchema,
  CreateDocResponseSchema,
  DocOutputSchema,
  ListDocsOutputSchema,
  MoveDocBodySchema,
  MoveDocResponseSchema,
  RenameDocBodySchema,
  RenameDocResponseSchema,
} from './schemas.ts';
import {
  ERROR_RESPONSES,
  executionContext,
  IdempotencyHeader,
  MOVE_ERRORS,
  MOVE_NOTE,
  ReplayedHeader,
  SESSION_SECURITY,
  WorkspaceParam,
} from '../../platform/http/route-kit.ts';

const LOCATOR = z.string().min(1).max(100).describe('The id (UUID) or the ref (DOC-12, in any case) of the doc.');

const DOC_WRITE_ERRORS = {
  401: ERROR_RESPONSES.unauthenticated,
  403: ERROR_RESPONSES.forbidden,
  404: ERROR_RESPONSES.notFound,
  409: ERROR_RESPONSES.idempotencyConflict,
  413: ERROR_RESPONSES.payloadTooLarge,
  415: ERROR_RESPONSES.unsupportedMediaType,
  422: ERROR_RESPONSES.validation,
  500: ERROR_RESPONSES.internal,
} as const;

const DOC_READ_ERRORS = {
  401: ERROR_RESPONSES.unauthenticated,
  403: ERROR_RESPONSES.forbidden,
  404: ERROR_RESPONSES.notFound,
  422: ERROR_RESPONSES.validation,
  500: ERROR_RESPONSES.internal,
} as const;

const WRITE_NOTE =
  'Only the person writes docs (an agent gets 403). Requires the `Idempotency-Key` header: the same key with the same request returns the stored response, ' +
  'with `Idempotency-Replayed: true`; with a different request, 409 with `details.reason: idempotency`.';

export const createDocRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/docs',
  tags: ['Docs'],
  summary: 'Create a doc',
  description:
    `${WRITE_NOTE} The doc always has a place (\`location\`: space, folder or list) and is born synchronously, empty or with the initial \`contentMd\` ` +
    '(Markdown in NFC, without NUL, up to 1 MiB in UTF-8 bytes; above that, 422 `too_big` on `body.contentMd`; the API body limit, 1 MB, applies first). ' +
    'A place that does not exist in the workspace returns 404 with the resource (`space`, `folder` or `list`).',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: CreateDocInputSchema } } },
  },
  responses: {
    201: { description: 'Doc created: id, ref (`DOC-n`) and revision.', content: { 'application/json': { schema: CreateDocResponseSchema } } },
    200: {
      description: 'Idempotent replay: the doc this key already created.',
      headers: ReplayedHeader,
      content: { 'application/json': { schema: CreateDocResponseSchema } },
    },
    ...DOC_WRITE_ERRORS,
  },
});

export const listDocsRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/docs',
  tags: ['Docs'],
  summary: 'A page of docs',
  description:
    'Most recent to oldest (last change and id), without archived or deleted ones, with a summary and word count (without the text). ' +
    'With no filter, all the docs in the workspace; `spaceId`, `folderId` and `listId` filter by a place (at most one: two or more return 422; a place that does not exist returns 404). ' +
    'Cursor pagination: the `nextCursor` is only valid for the same filter (another one returns 422 `cursor_query_mismatch` on `query.cursor`).',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    query: z.object({
      spaceId: SpaceId.optional().describe('Only the docs of this space (directly in it).'),
      folderId: FolderId.optional().describe('Only the docs of this folder.'),
      listId: ListId.optional().describe('Only the docs of this list.'),
      cursor: z.string().min(1).max(CURSOR_MAX_LENGTH).optional().describe('The `nextCursor` of the previous page, uninterpreted.'),
      limit: z.coerce.number().int().min(1).max(PAGE_LIMIT_MAX).optional().describe(`Items per page, from 1 to ${String(PAGE_LIMIT_MAX)} (default 50).`),
    }),
  },
  responses: {
    200: { description: 'The page of docs.', content: { 'application/json': { schema: ListDocsOutputSchema } } },
    ...DOC_READ_ERRORS,
  },
});

export const getDocRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/docs/{doc}',
  tags: ['Docs'],
  summary: 'A doc, by id or by ref',
  description:
    'The title, the metadata and the Markdown projection (`contentMd`, the read without the editor). An archived doc, a deleted one, or one from another workspace or type returns 404; ' +
    'text that is neither an id nor a ref returns 422 `invalid_locator` on `path.doc`.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam.extend({ doc: LOCATOR }) },
  responses: {
    200: { description: 'The doc.', content: { 'application/json': { schema: DocOutputSchema } } },
    ...DOC_READ_ERRORS,
  },
});

export const renameDocRoute = createRoute({
  method: 'patch',
  path: '/workspaces/{workspaceId}/docs/{doc}',
  tags: ['Docs'],
  summary: 'Rename a doc',
  description:
    `${WRITE_NOTE} The doc comes by id or by ref; the body is only the title, with the creation rules. A new title raises the revision; a title equal to the current one writes nothing. ` +
    'There is no expected revision: the editor raises the revision on every save, and the last write wins.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ doc: LOCATOR }),
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: RenameDocBodySchema } } },
  },
  responses: {
    200: {
      description: 'The doc as it ended up; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: z.object({ 'Idempotency-Replayed': z.literal('true').optional() }),
      content: { 'application/json': { schema: RenameDocResponseSchema } },
    },
    ...DOC_WRITE_ERRORS,
  },
});

export const moveDocRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/docs/{doc}/move',
  tags: ['Docs'],
  summary: 'Move a doc to a space, a folder or a list and place it among the docs there',
  description:
    `${MOVE_NOTE} The doc comes by id or by ref; the neighbors are doc ids. Moving does not raise the doc revision nor touch the editor; the place changes the doc's ` +
    '`updatedAt`, reordering does not. A doc that does not exist, is archived, is in the trash or whose place is archived returns 404 `doc`; a destination that does not ' +
    'exist or is archived, 404 of its kind.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ doc: LOCATOR }),
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: MoveDocBodySchema } } },
  },
  responses: {
    200: {
      description: 'The doc where it is now; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: z.object({ 'Idempotency-Replayed': z.literal('true').optional() }),
      content: { 'application/json': { schema: MoveDocResponseSchema } },
    },
    ...MOVE_ERRORS,
  },
});

export function createDocHandler(deps: AppDeps): RouteHandler<typeof createDocRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { response, replayed } = await deps.core.createDoc(ctx, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (!replayed) return c.json(response, 201);
    c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function listDocsHandler(deps: AppDeps): RouteHandler<typeof listDocsRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { spaceId, folderId, listId, cursor, limit } = c.req.valid('query');
    const input: ListDocsInput = {
      ...(spaceId === undefined ? {} : { spaceId }),
      ...(folderId === undefined ? {} : { folderId }),
      ...(listId === undefined ? {} : { listId }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    };
    return c.json(await deps.core.listDocs(ctx, input), 200);
  };
}

export function getDocHandler(deps: AppDeps): RouteHandler<typeof getDocRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, doc } = c.req.valid('param');
    return c.json(await deps.core.getDoc(await executionContext(deps, c, workspaceId), doc), 200);
  };
}

export function renameDocHandler(deps: AppDeps): RouteHandler<typeof renameDocRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, doc } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.renameDoc(ctx, doc, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function moveDocHandler(deps: AppDeps): RouteHandler<typeof moveDocRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, doc } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.moveDoc(ctx, doc, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
