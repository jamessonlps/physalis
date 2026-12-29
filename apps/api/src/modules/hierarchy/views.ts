import { ListId, ViewId } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import {
  CreateViewInputSchema,
  DeleteViewResponseSchema,
  ListViewsOutputSchema,
  SaveOriginViewInputSchema,
  UpdateViewBodySchema,
  ViewSchema,
} from './schemas.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

const TAGS = ['Views'];
const ListParam = WorkspaceParam.extend({ listId: ListId });
const ViewParam = ListParam.extend({ viewId: ViewId });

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
  'Only the person reads and writes views (an agent gets 403). Requires the `Idempotency-Key` header: the same key with the same request returns the stored response, ' +
  'with `Idempotency-Replayed: true`; with a different request, 409 with `details.reason: idempotency`. A view is a screen preference: it does not enter the activity. ' +
  'A list that does not exist, belongs to another workspace or is archived returns 404 (`details.resource: list`); a view that does not belong to that list returns 404 (`details.resource: view`).';

const VALIDATION_NOTE =
  '422 errors: `built_in_view` on `viewId` (renaming or deleting the built-in view), `too_many_views` on `kind` (the list already has 50 views, the built-in ones count), ' +
  '`empty_update` on `[]` (neither name nor options), `unknown_tag` on `options.tagIds[i]`, `unknown_field` on `options.columns[i]`, `options.cardFieldIds[i]` or `options.groupBy` ' +
  '(the field does not exist in the workspace; a field inactive in the list is valid), `invalid_group_by` on `options.groupBy` (the field is not a dropdown) and `duplicate_value` on `options.<key>[i]` ' +
  '(a repeated value in `columns`, `cardFieldIds`, `tagIds`, `priorities` or `types`). An invalid request writes nothing.';

const REVISION_NOTE = 'The revision goes up by 1 on every write that changes the view. A different expected revision returns 409 with `details.reason: revision`: re-read the views.';

export const listViewsRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/lists/{listId}/views',
  tags: TAGS,
  summary: 'Saved views of a list',
  description:
    'Only the views that have a row: the built-in ones first (List and then Board), the others by creation and id. A built-in view with no row does not appear: ' +
    'it stays virtual until the first "Save" and the interface synthesizes it. An agent gets 403.',
  security: SESSION_SECURITY,
  request: { params: ListParam },
  responses: {
    200: { description: 'The views of the list.', content: { 'application/json': { schema: ListViewsOutputSchema } } },
    ...READ_ERRORS,
  },
});

export const createViewRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/lists/{listId}/views',
  tags: TAGS,
  summary: 'Create a saved view',
  description:
    `${WRITE_NOTE} Creates a view that is not built-in; also serves "Save as new view" and "Duplicate". The name has 1 to 100 characters and may repeat that of another view. ` +
    VALIDATION_NOTE,
  security: SESSION_SECURITY,
  request: {
    params: ListParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: CreateViewInputSchema } } },
  },
  responses: {
    201: { description: 'The created view.', content: { 'application/json': { schema: ViewSchema } } },
    200: {
      description: 'Idempotent replay: the view this key already created.',
      headers: z.object({ 'Idempotency-Replayed': z.literal('true') }),
      content: { 'application/json': { schema: ViewSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const updateViewRoute = createRoute({
  method: 'patch',
  path: '/workspaces/{workspaceId}/lists/{listId}/views/{viewId}',
  tags: TAGS,
  summary: 'Rename a view or change its options',
  description:
    `${WRITE_NOTE} The body brings the revision the client saw and \`name\`, \`options\` or both. ${REVISION_NOTE} A built-in view is not renamed, but its options change. ${VALIDATION_NOTE}`,
  security: SESSION_SECURITY,
  request: {
    params: ViewParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: UpdateViewBodySchema } } },
  },
  responses: {
    200: {
      description: 'The view as it ended up; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: ViewSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const deleteViewRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/lists/{listId}/views/{viewId}',
  tags: TAGS,
  summary: 'Delete a saved view',
  description: `${WRITE_NOTE} A built-in view is not deleted (422 \`built_in_view\`).`,
  security: SESSION_SECURITY,
  request: { params: ViewParam, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The id of the deleted view; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: DeleteViewResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const saveOriginViewRoute = createRoute({
  method: 'put',
  path: '/workspaces/{workspaceId}/lists/{listId}/origin-views',
  tags: TAGS,
  summary: 'Save the options of the built-in view of a kind',
  description:
    `${WRITE_NOTE} Writes the options of the built-in view of the kind (\`list\` or \`board\`) and creates the row on first use: \`expectedRevision: null\` means "I expect it not to exist yet" ` +
    `(409 \`revision\` if another tab already created it); an integer is the revision of the row the client saw. ${REVISION_NOTE} ${VALIDATION_NOTE}`,
  security: SESSION_SECURITY,
  request: {
    params: ListParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: SaveOriginViewInputSchema } } },
  },
  responses: {
    200: {
      description: 'The built-in view as it ended up; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: ViewSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export function listViewsHandler(deps: AppDeps): RouteHandler<typeof listViewsRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, listId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    return c.json(await deps.core.listViews(ctx, listId), 200);
  };
}

export function createViewHandler(deps: AppDeps): RouteHandler<typeof createViewRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, listId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.createView(ctx, listId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (!replayed) return c.json(response, 201);
    c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function updateViewHandler(deps: AppDeps): RouteHandler<typeof updateViewRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, listId, viewId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.updateView(ctx, listId, viewId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function deleteViewHandler(deps: AppDeps): RouteHandler<typeof deleteViewRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, listId, viewId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.deleteView(ctx, listId, viewId, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function saveOriginViewHandler(deps: AppDeps): RouteHandler<typeof saveOriginViewRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, listId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.saveOriginView(ctx, listId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
