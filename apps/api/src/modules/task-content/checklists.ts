import { ChecklistId, ChecklistItemId, TaskId } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import {
  AddChecklistItemBodySchema,
  ChecklistSchema,
  CreateChecklistBodySchema,
  DeleteChecklistResponseSchema,
  ListChecklistsOutputSchema,
  RenameChecklistBodySchema,
  ReorderChecklistItemsBodySchema,
  UpdateChecklistItemBodySchema,
} from './schemas.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

const ReadTaskParam = WorkspaceParam.extend({ task: z.string().min(1).max(100).describe('The id (UUID) or the ref (TASK-12) of the task.') });
const WriteTaskParam = WorkspaceParam.extend({ task: TaskId.describe('The id (UUID) of the task; the ref is not accepted on writes.') });
const ChecklistParam = WorkspaceParam.extend({ checklistId: ChecklistId });
const ItemParam = ChecklistParam.extend({ itemId: ChecklistItemId });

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
  'Only the person writes checklists (an agent gets 403). Requires the `Idempotency-Key` header: the same key with the same request returns the stored response, ' +
  'with `Idempotency-Replayed: true`; with a different request, 409 with `details.reason: idempotency`. ' +
  'The write locks the task and re-reads the checklist and the item under the lock: what disappeared in between returns 404. An archived task returns 422 `task_archived` on `taskId`; ' +
  'a deleted one or one from another workspace, 404. The task revision does not change, and a change with no effect only stores the response.';

const CHECKLIST_RESPONSE = (description: string) =>
  ({
    200: { description: `${description} With \`Idempotency-Replayed: true\` when the request is a replay.`, headers: REPLAYED, content: { 'application/json': { schema: ChecklistSchema } } },
    ...WRITE_ERRORS,
  }) as const;

export const listChecklistsRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/tasks/{task}/checklists',
  tags: ['Checklists'],
  summary: 'Checklists of a task',
  description:
    'By creation and id, with the items in order. `taskId` is the task id, even when the read was by ref. An archived task, a deleted one or one from another workspace returns 404. Also works for an agent.',
  security: SESSION_SECURITY,
  request: { params: ReadTaskParam },
  responses: {
    200: { description: 'The checklists of the task.', content: { 'application/json': { schema: ListChecklistsOutputSchema } } },
    ...READ_ERRORS,
  },
});

export const createChecklistRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/tasks/{task}/checklists',
  tags: ['Checklists'],
  summary: 'Create a checklist on the task',
  description: `${WRITE_NOTE} The title has 1 to 200 characters, with no spaces at the ends (422 on \`body.title\`). There is no limit on the number of checklists.`,
  security: SESSION_SECURITY,
  request: {
    params: WriteTaskParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: CreateChecklistBodySchema } } },
  },
  responses: {
    201: { description: 'The created checklist, empty.', content: { 'application/json': { schema: ChecklistSchema } } },
    200: {
      description: 'Idempotent replay: the checklist this key already created, as it was the first time.',
      headers: z.object({ 'Idempotency-Replayed': z.literal('true') }),
      content: { 'application/json': { schema: ChecklistSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const renameChecklistRoute = createRoute({
  method: 'patch',
  path: '/workspaces/{workspaceId}/checklists/{checklistId}',
  tags: ['Checklists'],
  summary: 'Rename a checklist',
  description: `${WRITE_NOTE} The same title writes nothing.`,
  security: SESSION_SECURITY,
  request: {
    params: ChecklistParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: RenameChecklistBodySchema } } },
  },
  responses: CHECKLIST_RESPONSE('The checklist as it ended up.'),
});

export const deleteChecklistRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/checklists/{checklistId}',
  tags: ['Checklists'],
  summary: 'Delete a checklist and its items',
  description: `${WRITE_NOTE} The items go in cascade; deleting again (with another key) returns 404.`,
  security: SESSION_SECURITY,
  request: { params: ChecklistParam, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The id of the deleted checklist; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: DeleteChecklistResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const addChecklistItemRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/checklists/{checklistId}/items',
  tags: ['Checklists'],
  summary: 'Add an item to the end of the checklist',
  description: `${WRITE_NOTE} The item is born unchecked and at the end; the text has 1 to 500 characters, with no spaces at the ends (422 on \`body.text\`), and repeated text is valid.`,
  security: SESSION_SECURITY,
  request: {
    params: ChecklistParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: AddChecklistItemBodySchema } } },
  },
  responses: {
    201: { description: 'The checklist with the new item at the end.', content: { 'application/json': { schema: ChecklistSchema } } },
    200: {
      description: 'Idempotent replay: the checklist as this key left it the first time.',
      headers: z.object({ 'Idempotency-Replayed': z.literal('true') }),
      content: { 'application/json': { schema: ChecklistSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const reorderChecklistItemsRoute = createRoute({
  method: 'put',
  path: '/workspaces/{workspaceId}/checklists/{checklistId}/items/order',
  tags: ['Checklists'],
  summary: 'Reorder the items of the checklist',
  description:
    `${WRITE_NOTE} The body is the exact permutation of the checklist items: the same set, no repeats, nothing missing, nothing extra and no id from another checklist; ` +
    'otherwise 422 with the code `order_mismatch` on `itemIds` and nothing is written. The same order writes nothing.',
  security: SESSION_SECURITY,
  request: {
    params: ChecklistParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: ReorderChecklistItemsBodySchema } } },
  },
  responses: CHECKLIST_RESPONSE('The checklist with the items in the new order.'),
});

export const updateChecklistItemRoute = createRoute({
  method: 'patch',
  path: '/workspaces/{workspaceId}/checklists/{checklistId}/items/{itemId}',
  tags: ['Checklists'],
  summary: 'Check, uncheck or rename an item',
  description: `${WRITE_NOTE} The body carries the text, the mark (\`done\`) or both; with neither, 422 with the code \`empty_changes\`. What is already so writes nothing.`,
  security: SESSION_SECURITY,
  request: {
    params: ItemParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: UpdateChecklistItemBodySchema } } },
  },
  responses: CHECKLIST_RESPONSE('The checklist as it ended up.'),
});

export const deleteChecklistItemRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/checklists/{checklistId}/items/{itemId}',
  tags: ['Checklists'],
  summary: 'Delete an item of the checklist',
  description: `${WRITE_NOTE} An item that does not exist or belongs to another checklist returns 404; so does deleting again (with another key).`,
  security: SESSION_SECURITY,
  request: { params: ItemParam, headers: IdempotencyHeader },
  responses: CHECKLIST_RESPONSE('The checklist without the item.'),
});

export function listChecklistsHandler(deps: AppDeps): RouteHandler<typeof listChecklistsRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    return c.json(await deps.core.listChecklists(ctx, task), 200);
  };
}

export function createChecklistHandler(deps: AppDeps): RouteHandler<typeof createChecklistRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.createChecklist(ctx, task, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (!replayed) return c.json(response, 201);
    c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function renameChecklistHandler(deps: AppDeps): RouteHandler<typeof renameChecklistRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, checklistId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.renameChecklist(ctx, checklistId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function deleteChecklistHandler(deps: AppDeps): RouteHandler<typeof deleteChecklistRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, checklistId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.deleteChecklist(ctx, checklistId, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function addChecklistItemHandler(deps: AppDeps): RouteHandler<typeof addChecklistItemRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, checklistId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.addChecklistItem(ctx, checklistId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (!replayed) return c.json(response, 201);
    c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function reorderChecklistItemsHandler(deps: AppDeps): RouteHandler<typeof reorderChecklistItemsRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, checklistId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.reorderChecklistItems(ctx, checklistId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function updateChecklistItemHandler(deps: AppDeps): RouteHandler<typeof updateChecklistItemRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, checklistId, itemId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.updateChecklistItem(ctx, checklistId, itemId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function deleteChecklistItemHandler(deps: AppDeps): RouteHandler<typeof deleteChecklistItemRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, checklistId, itemId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.deleteChecklistItem(ctx, checklistId, itemId, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
