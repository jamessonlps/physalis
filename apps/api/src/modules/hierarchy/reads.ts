import { createRoute, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { executionContext, SESSION_SECURITY, TASK_READ_ERRORS, WorkspaceParam } from '../../platform/http/route-kit.ts';
import { HierarchyOutputSchema, ListActorsOutputSchema } from './schemas.ts';

export const listActorsRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/actors',
  tags: ['Reads'],
  summary: 'People and agents of the workspace',
  description:
    'All the actors of the workspace, people before agents and, within each kind, by name and id. Agents of revoked tokens stay in the list, ' +
    'because they appear in the activity. No pagination: the list is small.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam },
  responses: {
    200: { description: 'The actors of the workspace.', content: { 'application/json': { schema: ListActorsOutputSchema } } },
    ...TASK_READ_ERRORS,
  },
});

export const hierarchyRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/hierarchy',
  tags: ['Reads'],
  summary: 'Spaces, folders and lists of the workspace',
  description: 'Each level by position (inside a folder: its subfolders, at any level, then its lists and docs), with the statuses of each list (by group and position) and the open first-level tasks.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam },
  responses: {
    200: { description: 'The hierarchy of the workspace.', content: { 'application/json': { schema: HierarchyOutputSchema } } },
    ...TASK_READ_ERRORS,
  },
});

export function listActorsHandler(deps: AppDeps): RouteHandler<typeof listActorsRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    return c.json(await deps.core.listActors(ctx), 200);
  };
}

export function hierarchyHandler(deps: AppDeps): RouteHandler<typeof hierarchyRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    return c.json(await deps.core.getHierarchy(ctx), 200);
  };
}
