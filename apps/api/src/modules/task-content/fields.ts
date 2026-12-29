import { FieldId } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { CreateFieldInputSchema, DeleteFieldResponseSchema, FieldDefSchema, ListFieldsOutputSchema, UpdateFieldBodySchema } from './schemas.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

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
  'Only the person writes fields (an agent gets 403). Requires the `Idempotency-Key` header: the same key with the same request returns the stored response, ' +
  'with `Idempotency-Replayed: true`; with a different request, 409 with `details.reason: idempotency`.';

const VALIDATION_NOTE =
  '422 errors: `name_taken` and `native_field_name` on `name`; `options_required` (a dropdown with no option) and `options_not_allowed` (an option on a field that is not a dropdown) on `options`; ' +
  '`unknown_option` and `duplicate_option` on `options[i].id`; `unknown_list` on `listIds[i]` (the list is not in the workspace; an archived one is valid).';

export const listFieldsRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/fields',
  tags: ['Fields'],
  summary: 'Custom fields of the workspace, with how many tasks have a value in each',
  description:
    'By creation and id, with the options in order and the lists where each field is active. `taskCount` counts the non-archived, non-deleted tasks with a value in the field, ' +
    'subtasks and closed ones included, even if the field is inactive in their list. No pagination: the list is small.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam },
  responses: {
    200: { description: 'The fields of the workspace.', content: { 'application/json': { schema: ListFieldsOutputSchema } } },
    ...READ_ERRORS,
  },
});

export const createFieldRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/fields',
  tags: ['Fields'],
  summary: 'Create a custom field',
  description:
    `${WRITE_NOTE} The type (\`text\`, \`number\`, \`date\` or \`dropdown\`) is valid forever. The name is unique in the workspace ignoring case, but accent-sensitive, ` +
    'and cannot repeat a native task field (Description, Estimate and others). A dropdown takes 1 to 50 options, in array order, and none with an `id`; the other types take `options: []`. ' +
    `\`listIds\` are the lists where the field is active (no repeats, up to 200). ${VALIDATION_NOTE}`,
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: CreateFieldInputSchema } } },
  },
  responses: {
    201: { description: 'The created field.', content: { 'application/json': { schema: FieldDefSchema } } },
    200: {
      description: 'Idempotent replay: the field this key already created.',
      headers: z.object({ 'Idempotency-Replayed': z.literal('true') }),
      content: { 'application/json': { schema: FieldDefSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const updateFieldRoute = createRoute({
  method: 'patch',
  path: '/workspaces/{workspaceId}/fields/{fieldId}',
  tags: ['Fields'],
  summary: 'Edit the name, the options or the lists of a field',
  description:
    `${WRITE_NOTE} The body brings \`name\`, \`options\`, \`listIds\` or more than one; with none, 422 \`empty_changes\`. The type does not change: a \`type\` in the body returns 422, it is never ignored. ` +
    '`options` is the whole set, in order: an option with `id` keeps the id and the value (renaming or recoloring loses nothing), one without `id` is new, and one that did not come is deleted ' +
    'together with the values that use it. `listIds` is the whole set of active lists; deactivating a list keeps the values. Fields have no revision: the last write wins. ' +
    `Changing only the case of the name is valid. A field that does not exist in the workspace returns 404. ${VALIDATION_NOTE}`,
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ fieldId: FieldId }),
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: UpdateFieldBodySchema } } },
  },
  responses: {
    200: {
      description: 'The field as it ended up; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: FieldDefSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const deleteFieldRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/fields/{fieldId}',
  tags: ['Fields'],
  summary: 'Delete a custom field',
  description:
    `${WRITE_NOTE} The options, the per-list activations and the values of the field go with it; tasks get no activity for it. A field that does not exist in the workspace returns 404.`,
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam.extend({ fieldId: FieldId }), headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The id of the deleted field; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: DeleteFieldResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export function listFieldsHandler(deps: AppDeps): RouteHandler<typeof listFieldsRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    return c.json(await deps.core.listFields(ctx), 200);
  };
}

export function createFieldHandler(deps: AppDeps): RouteHandler<typeof createFieldRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { response, replayed } = await deps.core.createField(ctx, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (!replayed) return c.json(response, 201);
    c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function updateFieldHandler(deps: AppDeps): RouteHandler<typeof updateFieldRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, fieldId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.updateField(ctx, fieldId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function deleteFieldHandler(deps: AppDeps): RouteHandler<typeof deleteFieldRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, fieldId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.deleteField(ctx, fieldId, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
