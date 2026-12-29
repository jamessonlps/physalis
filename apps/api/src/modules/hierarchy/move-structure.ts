import { FolderId, ListId, SpaceId } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { executionContext, IdempotencyHeader, MOVE_ERRORS, MOVE_NOTE, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';
import {
  MoveFolderBodySchema,
  MoveFolderResponseSchema,
  MoveListBodySchema,
  MoveListResponseSchema,
  ReorderSpaceBodySchema,
  ReorderSpaceResponseSchema,
} from './schemas.ts';

const ReplayedOptional = z.object({ 'Idempotency-Replayed': z.literal('true').optional() });

export const reorderSpaceRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/spaces/{spaceId}/reorder',
  tags: ['Structure'],
  summary: 'Reorder a space among the spaces of the workspace',
  description: `${MOVE_NOTE} A space does not change parent: it only reorders. A space that does not exist or is archived returns 404.`,
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ spaceId: SpaceId }),
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: ReorderSpaceBodySchema } } },
  },
  responses: {
    200: { description: 'The reordered space; with `Idempotency-Replayed: true` when the request is a replay.', headers: ReplayedOptional, content: { 'application/json': { schema: ReorderSpaceResponseSchema } } },
    ...MOVE_ERRORS,
  },
});

export const moveFolderRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/folders/{folderId}/move',
  tags: ['Structure'],
  summary: 'Move a folder, with its whole subtree, and place it among its new siblings',
  description:
    `${MOVE_NOTE} The folder takes its subfolders, lists and docs along; between spaces, all of them change space. A folder, space or parent that does not exist, ` +
    'is archived or has an archived folder above it returns 404. At `parentFolderId`: a parent in another space is 422 `folder_outside_space`, the folder itself or one of ' +
    'its descendants is 422 `folder_cycle`, and a subtree that would pass the 4th level (the archived folders count) is 422 `folder_too_deep`.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ folderId: FolderId }),
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: MoveFolderBodySchema } } },
  },
  responses: {
    200: {
      description: 'The folder where it is now; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: ReplayedOptional,
      content: { 'application/json': { schema: MoveFolderResponseSchema } },
    },
    ...MOVE_ERRORS,
  },
});

export const moveListRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/lists/{listId}/move',
  tags: ['Structure'],
  summary: 'Move a list to a space or a folder and place it among its new siblings',
  description:
    `${MOVE_NOTE} The tasks, statuses, favorites and views stay with the list. A list, space or folder that does not exist, is archived or has an archived folder above it ` +
    'returns 404; a folder in another space is 422 `folder_outside_space` at `folderId`.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ listId: ListId }),
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: MoveListBodySchema } } },
  },
  responses: {
    200: {
      description: 'The list where it is now; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: ReplayedOptional,
      content: { 'application/json': { schema: MoveListResponseSchema } },
    },
    ...MOVE_ERRORS,
  },
});

export function reorderSpaceHandler(deps: AppDeps): RouteHandler<typeof reorderSpaceRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, spaceId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.reorderSpace(ctx, spaceId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function moveFolderHandler(deps: AppDeps): RouteHandler<typeof moveFolderRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, folderId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.moveFolder(ctx, folderId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function moveListHandler(deps: AppDeps): RouteHandler<typeof moveListRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, listId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.moveList(ctx, listId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
