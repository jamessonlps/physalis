import {
  CreateTaskDocLinkInput,
  CreateTaskDocLinkResponse,
  Cursor,
  DeleteTaskLinkResponse,
  DOC_TASK_LINKS_MAX,
  ItemReferencesOutput,
  LinkId,
  REFERENCES_PAGE_DEFAULT,
  REFERENCES_PAGE_MAX,
  TASK_DOC_LINKS_MAX,
  TaskId,
  type ItemReferencesInput,
} from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

const TaskDocsOutputSchema = ItemReferencesOutput.extend({}).openapi('TaskDocsOutput');
const CreateTaskDocLinkBodySchema = CreateTaskDocLinkInput.extend({}).openapi('CreateTaskDocLinkBody');
const TaskDocLinkSchema = CreateTaskDocLinkResponse.extend({}).openapi('TaskDocLink');
const DeleteTaskDocLinkResponseSchema = DeleteTaskLinkResponse.extend({}).openapi('DeleteTaskDocLinkResponse');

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
  'Only the person links a task to a doc (an agent gets 403). Requires the `Idempotency-Key` header: the same key with the same request returns the stored response, ' +
  'with `Idempotency-Replayed: true`; with a different request, 409 with `details.reason: idempotency`.';

const ReferencesPageQuery = z.object({
  cursor: Cursor.optional().describe('The `nextCursor` of the previous page.'),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(REFERENCES_PAGE_MAX)
    .optional()
    .describe(`How many references, from 1 to ${String(REFERENCES_PAGE_MAX)} (default ${String(REFERENCES_PAGE_DEFAULT)}).`),
});

function referencesInput(query: { cursor?: string | undefined; limit?: number | undefined }): ItemReferencesInput {
  return { ...(query.cursor === undefined ? {} : { cursor: query.cursor }), ...(query.limit === undefined ? {} : { limit: query.limit }) };
}

const REFERENCES_NOTE =
  'Each entry is another task or doc with its `origins`, in this order: `linked` (the explicit link between a task and a doc; `linkId` is its id), ' +
  '`mentions` (this item cites the other in its text, `TASK-n`, `DOC-n` or `[[title]]`) and `mentioned_by` (the other one cites this item); ' +
  'an item with several origins comes once. A manual link between two tasks is not a reference (see the links of the task). ' +
  'Order: the linked ones first, then the most recently updated, then the id; keyset pages with `nextCursor`, bound to the item and to the filter ' +
  '(another item or filter is 422 `cursor_query_mismatch`). An archived, deleted or other-workspace item at the other end is left out and does not count in `total`.';

export const listTaskDocsRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/tasks/{task}/docs',
  tags: ['Links'],
  summary: 'Docs of a task',
  description:
    `The references of the task whose other end is a doc: the docs linked to it, the ones it cites and the ones that cite it. ${REFERENCES_NOTE} ` +
    '`itemId` is the task id, even when the read was by ref. An archived task, a deleted one, one from another workspace or the id of a doc returns 404. Also works for an agent.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ task: z.string().min(1).max(100).describe('The id (UUID) or the ref (TASK-12) of the task.') }),
    query: ReferencesPageQuery,
  },
  responses: {
    200: { description: 'A page of the docs of the task.', content: { 'application/json': { schema: TaskDocsOutputSchema } } },
    ...READ_ERRORS,
  },
});

export const createTaskDocLinkRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/tasks/{task}/docs',
  tags: ['Links'],
  summary: 'Link the task to a doc',
  description:
    `${WRITE_NOTE} Only accepts the id (UUID) of the task and of the doc, never the ref. The link holds for both sides and does not depend on the text. ` +
    `422 errors, all writing nothing: \`task_archived\` on \`path.taskId\`; \`already_linked\` (the pair is already linked) and \`links_limit\` (${String(TASK_DOC_LINKS_MAX)} docs per task ` +
    `or ${String(DOC_TASK_LINKS_MAX)} tasks per doc) on \`body.docId\`. The doc being nonexistent, archived, in the trash or from another workspace returns 404. ` +
    'Archiving or trashing either end keeps the link, which leaves the reads and comes back on restore. The link enters the activity of the task and of the doc; the task revision does not change.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ task: TaskId.describe('The id (UUID) of the task; the ref is not accepted on writes.') }),
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: CreateTaskDocLinkBodySchema } } },
  },
  responses: {
    201: { description: 'The created link, with the doc.', content: { 'application/json': { schema: TaskDocLinkSchema } } },
    200: {
      description: 'Idempotent replay: the link this key already created.',
      headers: z.object({ 'Idempotency-Replayed': z.literal('true') }),
      content: { 'application/json': { schema: TaskDocLinkSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const deleteTaskDocLinkRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/tasks/{task}/docs/{linkId}',
  tags: ['Links'],
  summary: 'Remove the link between the task and a doc',
  description:
    `${WRITE_NOTE} The link must be the explicit link between this task and a doc; any other (a link between two tasks included) returns 404. ` +
    'An archived task returns 422 `task_archived` on `path.taskId` (an archived or trashed doc does not prevent it). A mention in the text is not removed here: it leaves when the text loses it. ' +
    'The removal enters the activity of the task and of the doc; the task revision does not change.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ task: TaskId.describe('The id (UUID) of the task; the ref is not accepted on writes.'), linkId: LinkId }),
    headers: IdempotencyHeader,
  },
  responses: {
    200: {
      description: 'The id of the removed link; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: DeleteTaskDocLinkResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export function listTaskDocsHandler(deps: AppDeps): RouteHandler<typeof listTaskDocsRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    return c.json(await deps.core.listTaskDocs(await executionContext(deps, c, workspaceId), task, referencesInput(c.req.valid('query'))), 200);
  };
}

export function createTaskDocLinkHandler(deps: AppDeps): RouteHandler<typeof createTaskDocLinkRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.createTaskDocLink(ctx, task, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (!replayed) return c.json(response, 201);
    c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function deleteTaskDocLinkHandler(deps: AppDeps): RouteHandler<typeof deleteTaskDocLinkRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task, linkId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.deleteTaskDocLink(ctx, task, linkId, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
