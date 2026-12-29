import { FolderId, ListId, SpaceId } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import {
  CreateFolderInputSchema,
  CreateFolderResponseSchema,
  CreateListInputSchema,
  CreateListResponseSchema,
  CreateSpaceInputSchema,
  CreateSpaceResponseSchema,
  RenameFolderResponseSchema,
  RenameListResponseSchema,
  RenameSpaceResponseSchema,
  RenameStructureBodySchema,
} from './schemas.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, ReplayedHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

const STRUCTURE_ERRORS = {
  401: ERROR_RESPONSES.unauthenticated,
  403: ERROR_RESPONSES.forbidden,
  404: ERROR_RESPONSES.notFound,
  409: ERROR_RESPONSES.idempotencyConflict,
  413: ERROR_RESPONSES.payloadTooLarge,
  415: ERROR_RESPONSES.unsupportedMediaType,
  422: ERROR_RESPONSES.validation,
  500: ERROR_RESPONSES.internal,
} as const;

const IDEMPOTENCY_NOTE =
  'Requires the `Idempotency-Key` header: the same key with the same request returns the same item, with 200 and `Idempotency-Replayed: true`, without creating another; ' +
  'with a different request, 409 with `details.reason: idempotency`. The item goes at the end of its level.';

export const createSpaceRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/spaces',
  tags: ['Structure'],
  summary: 'Create a space',
  description: IDEMPOTENCY_NOTE,
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: CreateSpaceInputSchema } } },
  },
  responses: {
    201: { description: 'Space created: the space id.', content: { 'application/json': { schema: CreateSpaceResponseSchema } } },
    200: {
      description: 'Idempotent replay: the id of the space this key already created.',
      headers: ReplayedHeader,
      content: { 'application/json': { schema: CreateSpaceResponseSchema } },
    },
    ...STRUCTURE_ERRORS,
  },
});

export const createFolderRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/folders',
  tags: ['Structure'],
  summary: 'Create a folder in a space or inside another folder',
  description:
    `${IDEMPOTENCY_NOTE} A space that does not exist in the workspace returns 404. With \`parentFolderId\`, the folder goes inside that folder ` +
    '(up to 4 folder levels): a parent that does not exist, is archived or has an archived folder above it returns 404; a parent in another space ' +
    'is 422 `folder_outside_space` and a parent already at the 4th level is 422 `folder_too_deep`, both at `parentFolderId`.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: CreateFolderInputSchema } } },
  },
  responses: {
    201: { description: 'Folder created: the folder id.', content: { 'application/json': { schema: CreateFolderResponseSchema } } },
    200: {
      description: 'Idempotent replay: the id of the folder this key already created.',
      headers: ReplayedHeader,
      content: { 'application/json': { schema: CreateFolderResponseSchema } },
    },
    ...STRUCTURE_ERRORS,
  },
});

export const createListRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/lists',
  tags: ['Structure'],
  summary: 'Create a list in a space, or in a folder of it',
  description:
    `${IDEMPOTENCY_NOTE} Without \`folderId\` (absent or null), the list goes directly in the space; with a folder, it must belong to the given space ` +
    '(otherwise 422 on the path `body.folderId`). The list is born with the three default statuses. A space or folder that does not exist in the workspace returns 404.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: CreateListInputSchema } } },
  },
  responses: {
    201: { description: 'List created: the list id.', content: { 'application/json': { schema: CreateListResponseSchema } } },
    200: {
      description: 'Idempotent replay: the id of the list this key already created.',
      headers: ReplayedHeader,
      content: { 'application/json': { schema: CreateListResponseSchema } },
    },
    ...STRUCTURE_ERRORS,
  },
});

export function createSpaceHandler(deps: AppDeps): RouteHandler<typeof createSpaceRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { response, replayed } = await deps.core.createSpace(ctx, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (!replayed) return c.json(response, 201);
    c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function createFolderHandler(deps: AppDeps): RouteHandler<typeof createFolderRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { response, replayed } = await deps.core.createFolder(ctx, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (!replayed) return c.json(response, 201);
    c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function createListHandler(deps: AppDeps): RouteHandler<typeof createListRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { response, replayed } = await deps.core.createList(ctx, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (!replayed) return c.json(response, 201);
    c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

const RENAME_NOTE =
  'Only the person renames (an agent gets 403). Requires the `Idempotency-Key` header: the same key with the same request returns the stored response, ' +
  'with `Idempotency-Replayed: true`; with a different request, 409 with `details.reason: idempotency`. The body is only the name, with the creation rules. ' +
  'Spaces, folders and lists have no revision: the last write wins. A name equal to the current one writes no activity. The response is the renamed node.';

export const renameSpaceRoute = createRoute({
  method: 'patch',
  path: '/workspaces/{workspaceId}/spaces/{spaceId}',
  tags: ['Structure'],
  summary: 'Rename a space',
  description: `${RENAME_NOTE} A space that does not exist in the workspace returns 404.`,
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ spaceId: SpaceId }),
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: RenameStructureBodySchema } } },
  },
  responses: {
    200: {
      description: 'The space as it ended up; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: z.object({ 'Idempotency-Replayed': z.literal('true').optional() }),
      content: { 'application/json': { schema: RenameSpaceResponseSchema } },
    },
    ...STRUCTURE_ERRORS,
  },
});

export const renameFolderRoute = createRoute({
  method: 'patch',
  path: '/workspaces/{workspaceId}/folders/{folderId}',
  tags: ['Structure'],
  summary: 'Rename a folder',
  description: `${RENAME_NOTE} A folder that does not exist in the workspace returns 404.`,
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ folderId: FolderId }),
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: RenameStructureBodySchema } } },
  },
  responses: {
    200: {
      description: 'The folder as it ended up, with the space it is in; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: z.object({ 'Idempotency-Replayed': z.literal('true').optional() }),
      content: { 'application/json': { schema: RenameFolderResponseSchema } },
    },
    ...STRUCTURE_ERRORS,
  },
});

export const renameListRoute = createRoute({
  method: 'patch',
  path: '/workspaces/{workspaceId}/lists/{listId}',
  tags: ['Structure'],
  summary: 'Rename a list',
  description: `${RENAME_NOTE} A list that does not exist in the workspace returns 404.`,
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ listId: ListId }),
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: RenameStructureBodySchema } } },
  },
  responses: {
    200: {
      description: 'The list as it ended up, with the space and folder it is in; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: z.object({ 'Idempotency-Replayed': z.literal('true').optional() }),
      content: { 'application/json': { schema: RenameListResponseSchema } },
    },
    ...STRUCTURE_ERRORS,
  },
});

export function renameSpaceHandler(deps: AppDeps): RouteHandler<typeof renameSpaceRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, spaceId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.renameSpace(ctx, spaceId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function renameFolderHandler(deps: AppDeps): RouteHandler<typeof renameFolderRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, folderId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.renameFolder(ctx, folderId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function renameListHandler(deps: AppDeps): RouteHandler<typeof renameListRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, listId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.renameList(ctx, listId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
