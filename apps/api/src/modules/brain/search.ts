import {
  Cursor,
  isSearchPeriodOrdered,
  ListId,
  SEARCH_KINDS,
  SEARCH_LIMIT_MAX,
  SEARCH_LISTS_MAX,
  SEARCH_PERIOD_ORDER,
  SearchFilterFields,
  SearchInput,
  SearchKind,
  StatusGroup,
  STATUS_GROUPS,
  SearchTasksInput,
} from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { recordSearch } from './metrics.ts';
import { ERROR_RESPONSES, executionContext, repeatable, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';
import { SearchPageSchema, SearchTasksOutputSchema } from './schemas.ts';

export const searchRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/search',
  tags: ['Search'],
  summary: 'Hybrid search of tasks and docs',
  description:
    'Search by words (websearch_to_tsquery syntax: quotes, OR, -term) and by meaning (embeddings), fused by RRF. ' +
    'The task or doc whose ref is the term (TASK-12, DOC-3) comes first; then by score (`score`), with a stable tie-break. ' +
    'Each item brings `kind` (`task` or `doc`), `matched` (the layers it appeared in) and `snippet`. ' +
    '`layers` lists the layers that contributed; `degraded: true` means the search by meaning failed and the page came from the words only. ' +
    'Optional filters, combined with AND: `kind` (repeatable; absent searches both), `list` (repeatable; tasks of those lists and docs that live in them; a list from another workspace returns 404), ' +
    '`statusGroup` (repeatable; drops the docs) and the period of the last change, `updatedFrom` and `updatedTo` (ISO with Z, inclusive; an inverted period returns 422). ' +
    'Cursor pagination: the `nextCursor` is only valid for the same term, the same filters and the same layers (another term or filter returns 422 `cursor_query_mismatch`; ' +
    'if the search by meaning went down or came back between pages, 422 `cursor_stale`: start over). The search reaches the first 100 of each layer.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    query: z
      .object({
        q: SearchInput.shape.q,
        limit: z.coerce.number().int().min(1).max(SEARCH_LIMIT_MAX).optional().describe('Maximum items per page (default 20).'),
        cursor: Cursor.optional().describe('The `nextCursor` of the previous page, uninterpreted.'),
        kind: repeatable(SearchKind)
          .refine((kinds) => kinds.length <= SEARCH_KINDS.length)
          .optional()
          .describe('Repeatable: `?kind=task&kind=doc`. Absent searches tasks and docs.'),
        list: repeatable(ListId)
          .refine((ids) => ids.length <= SEARCH_LISTS_MAX)
          .optional()
          .describe(`Repeatable: \`?list=<id>&list=<id>\`, up to ${String(SEARCH_LISTS_MAX)} lists. Only the tasks of those lists and the docs that live in them.`),
        statusGroup: repeatable(StatusGroup)
          .refine((groups) => groups.length <= STATUS_GROUPS.length)
          .optional()
          .describe('Repeatable: `?statusGroup=active&statusGroup=closed`. Only the tasks with statuses in those groups; docs are dropped.'),
        updatedFrom: SearchFilterFields.updatedFrom.describe('Only the items changed from this instant on (ISO with Z, inclusive).'),
        updatedTo: SearchFilterFields.updatedTo.describe('Only the items changed up to this instant (ISO with Z, inclusive); cannot be before `updatedFrom`.'),
      })
      .refine(isSearchPeriodOrdered, SEARCH_PERIOD_ORDER),
  },
  responses: {
    200: { description: 'A page of items, most relevant to least, with the layers and `degraded`.', content: { 'application/json': { schema: SearchPageSchema } } },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    422: ERROR_RESPONSES.validation,
    500: ERROR_RESPONSES.internal,
  },
});

export function searchHandler(deps: AppDeps): RouteHandler<typeof searchRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { q, limit, cursor, kind, list, statusGroup, updatedFrom, updatedTo } = c.req.valid('query');
    const input: SearchInput = {
      q,
      ...(limit === undefined ? {} : { limit }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(kind === undefined ? {} : { kinds: kind }),
      ...(list === undefined ? {} : { listIds: list }),
      ...(statusGroup === undefined ? {} : { statusGroups: statusGroup }),
      ...(updatedFrom === undefined ? {} : { updatedFrom }),
      ...(updatedTo === undefined ? {} : { updatedTo }),
    };
    const page = await deps.core.search(ctx, input);
    recordSearch(page.degraded);
    return c.json(page, 200);
  };
}

export const searchTasksRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/search/tasks',
  tags: ['Search'],
  summary: 'Search the workspace tasks by text',
  description:
    'Lexical search (websearch_to_tsquery syntax: quotes, OR, -term). The task whose ref is the term comes first; then by relevance (`score`), with a stable tie-break. ' +
    'Each result brings the task summary fields (status, priority, type, dates, assignee, estimate, revision, who changed it last and subtasks) and `snippet`, ' +
    'the description excerpt around the term, without Markdown, with the matching parts marked, or null when the term is only in the ref or the title. ' +
    'Optional filters, combined with AND: `list` (repeatable; a list from another workspace returns 404), `statusGroup` (repeatable) and the period of the last change, `updatedFrom` and `updatedTo` (ISO instants with Z, inclusive at both ends; an inverted period returns 422). ' +
    'Cursor pagination: the `nextCursor` is only valid for the same term and the same filters (another filter returns 422 on `cursor`, `cursor_query_mismatch`) and is null on the last page; the page size may change between calls.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    query: z
      .object({
        q: SearchTasksInput.shape.q,
        limit: z.coerce.number().int().min(1).max(SEARCH_LIMIT_MAX).optional().describe('Maximum results per page (default 20).'),
        cursor: Cursor.optional().describe('The `nextCursor` of the previous page, uninterpreted.'),
        list: repeatable(ListId)
          .refine((ids) => ids.length <= SEARCH_LISTS_MAX)
          .optional()
          .describe(`Repeatable: \`?list=<id>&list=<id>\`, up to ${String(SEARCH_LISTS_MAX)} lists. Only the tasks of those lists.`),
        statusGroup: repeatable(StatusGroup)
          .refine((groups) => groups.length <= STATUS_GROUPS.length)
          .optional()
          .describe('Repeatable: `?statusGroup=active&statusGroup=closed`. Only the tasks with statuses in those groups.'),
        updatedFrom: SearchFilterFields.updatedFrom.describe('Only the tasks changed from this instant on (ISO with Z, inclusive).'),
        updatedTo: SearchFilterFields.updatedTo.describe('Only the tasks changed up to this instant (ISO with Z, inclusive); cannot be before `updatedFrom`.'),
      })
      .refine(isSearchPeriodOrdered, SEARCH_PERIOD_ORDER),
  },
  responses: {
    200: { description: 'A page of results, most relevant to least.', content: { 'application/json': { schema: SearchTasksOutputSchema } } },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    422: ERROR_RESPONSES.validation,
    500: ERROR_RESPONSES.internal,
  },
});

export function searchTasksHandler(deps: AppDeps): RouteHandler<typeof searchTasksRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { q, limit, cursor, list, statusGroup, updatedFrom, updatedTo } = c.req.valid('query');
    const input: SearchTasksInput = {
      q,
      ...(limit === undefined ? {} : { limit }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(list === undefined ? {} : { listIds: list }),
      ...(statusGroup === undefined ? {} : { statusGroups: statusGroup }),
      ...(updatedFrom === undefined ? {} : { updatedFrom }),
      ...(updatedTo === undefined ? {} : { updatedTo }),
    };
    return c.json(await deps.core.searchTasks(ctx, input), 200);
  };
}
