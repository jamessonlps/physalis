import { Cursor, ItemReferencesOutput, LinkOtherKind, REFERENCES_PAGE_DEFAULT, REFERENCES_PAGE_MAX, type ItemReferencesInput } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { ERROR_RESPONSES, executionContext, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

const DocReferencesOutputSchema = ItemReferencesOutput.extend({}).openapi('DocReferencesOutput');

export const listDocReferencesRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/docs/{doc}/references',
  tags: ['Docs'],
  summary: 'References of a doc',
  description:
    'The tasks and docs tied to the doc, or only one kind (`kind`). Each entry is another task or doc with its `origins`, in this order: ' +
    '`linked` (the explicit link between a task and this doc; `linkId` is its id), `mentions` (this doc cites the other in its text) and `mentioned_by` (the other one cites this doc); ' +
    'an item with several origins comes once. Order: the linked ones first, then the most recently updated, then the id; keyset pages with `nextCursor`, bound to the doc and to `kind` ' +
    '(another doc or filter is 422 `cursor_query_mismatch`). An archived, deleted or other-workspace item at the other end is left out and does not count in `total`. ' +
    '`itemId` is the doc id, even when the read was by ref. An archived doc, one in the trash, from another workspace or the id of a task returns 404. Also works for an agent.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ doc: z.string().min(1).max(100).describe('The id (UUID) or the ref (DOC-12, in any case) of the doc.') }),
    query: z.object({
      kind: LinkOtherKind.optional().describe('Only the tasks (`task`) or only the docs (`doc`); both when absent.'),
      cursor: Cursor.optional().describe('The `nextCursor` of the previous page.'),
      limit: z.coerce
        .number()
        .int()
        .min(1)
        .max(REFERENCES_PAGE_MAX)
        .optional()
        .describe(`How many references, from 1 to ${String(REFERENCES_PAGE_MAX)} (default ${String(REFERENCES_PAGE_DEFAULT)}).`),
    }),
  },
  responses: {
    200: { description: 'A page of the references of the doc.', content: { 'application/json': { schema: DocReferencesOutputSchema } } },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    422: ERROR_RESPONSES.validation,
    500: ERROR_RESPONSES.internal,
  },
});

export function listDocReferencesHandler(deps: AppDeps): RouteHandler<typeof listDocReferencesRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, doc } = c.req.valid('param');
    const { kind, cursor, limit } = c.req.valid('query');
    const input: ItemReferencesInput = {
      ...(kind === undefined ? {} : { kind }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    };
    return c.json(await deps.core.listDocReferences(await executionContext(deps, c, workspaceId), doc, input), 200);
  };
}
