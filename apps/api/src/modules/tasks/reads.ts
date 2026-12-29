import {
  ActorId,
  CURSOR_MAX_LENGTH,
  FILTER_JSON_MAX,
  FILTER_MAX_DEPTH,
  FILTER_NODES_MAX,
  FilterGroup,
  IsoDate,
  ListId,
  ListSort,
  ListTasksFilters,
  PAGE_LIMIT_MAX,
  PriorityFilter,
  TAG_IDS_MAX,
  TagId,
  TaskType,
  validation,
  type ListTasksInput,
} from '@physalis/contracts';
import { DomainFailure } from '@physalis/core';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { executionContext, repeatable, SESSION_SECURITY, TASK_READ_ERRORS, WorkspaceParam } from '../../platform/http/route-kit.ts';
import { ListSubtasksOutputSchema, ListTaskActivityOutputSchema, ListTasksOutputSchema, MyWorkOutputSchema } from './schemas.ts';

const Cursor = z.string().min(1).max(CURSOR_MAX_LENGTH).describe('The `nextCursor` of the previous page, uninterpreted.');
const Limit = z.coerce
  .number()
  .int()
  .min(1)
  .max(PAGE_LIMIT_MAX)
  .describe(`Items per page, from 1 to ${String(PAGE_LIMIT_MAX)}.`);

const LOCATOR = z.string().min(1).max(100).describe('The id (UUID) or the ref (TASK-12) of the task.');

export const listTasksRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/lists/{listId}/tasks',
  tags: ['Reads'],
  summary: 'A page of the first-level tasks of the list',
  description:
    'Ordered by status group and position and, within it, by `sort`. Cursor pagination: send back the received `nextCursor` ' +
    'with the same filters and the same ordering (another query returns 422 on the path `query.cursor`); `total` counts the list with the filters, across all pages.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ listId: ListId }),
    query: z.object({
      sort: ListSort.optional().describe('Ordering within each status (default `manual`).'),
      priority: repeatable(PriorityFilter).optional().describe('Repeatable: `?priority=urgent&priority=none`. `none` is the task with no priority.'),
      type: repeatable(TaskType).optional().describe('Repeatable: `?type=bug&type=task`.'),
      tag: repeatable(TagId)
        .refine((ids) => ids.length <= TAG_IDS_MAX)
        .optional()
        .describe(`Repeatable: \`?tag=<id>&tag=<id>\`, up to ${String(TAG_IDS_MAX)} tags. Only the tasks that have any of them (OR). A tag that does not exist simply matches nothing.`),
      assignee: ActorId.optional().describe('Only the tasks of this assignee.'),
      showClosed: z
        .enum(['true', 'false'])
        .transform((value) => value === 'true')
        .optional()
        .describe('`true` includes the closed group (default `false`).'),
      q: ListTasksFilters.shape.q.describe('The ref (ignoring case) or a piece of the title (without accents and ignoring case).'),
      filter: z
        .string()
        .max(FILTER_JSON_MAX)
        .optional()
        .describe(
          `The advanced filter as JSON, only once, up to ${String(FILTER_JSON_MAX)} characters: a group \`{ kind: "group", id, combinator: "and" | "or", children }\` whose children are conditions ` +
            '`{ kind: "condition", id, field, operator, value }` or other groups (up to ' +
            `${String(FILTER_MAX_DEPTH)} levels inside the root, at most ${String(FILTER_NODES_MAX)} nodes). ` +
            'Fields: `status`, `status-group`, `priority`, `type`, `assignee`, `tag`, `due`, `start`, `estimate`, `title`, `blocked` and `field:<field id>`. ' +
            'On priority, the task with no priority is the value `none`. A condition with no value, a group with no condition and an id that does not exist neither filter nor fail. ' +
            'Combined with AND with the other filters. Unreadable JSON returns 422 `filter` `invalid_json`; a filter outside the contract, 422 under `filters.filter`. ' +
            'The `nextCursor` is only valid for the same filter (and, with `due` `overdue`, the same `today`).',
        ),
      today: IsoDate.optional().describe(
        'The date of today of whoever asks, YYYY-MM-DD, in their time zone (the API does not decide the time zone). Required when the filter has the `overdue` condition (overdue due date); without it, it is ignored.',
      ),
      cursor: Cursor.optional(),
      limit: Limit.optional().describe(`Items per page, from 1 to ${String(PAGE_LIMIT_MAX)} (default 50).`),
    }),
  },
  responses: {
    200: { description: 'The page of the list.', content: { 'application/json': { schema: ListTasksOutputSchema } } },
    ...TASK_READ_ERRORS,
  },
});

export const listSubtasksRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/tasks/{task}/subtasks',
  tags: ['Reads'],
  summary: 'Direct subtasks of a task',
  description: 'By position, without the archived or deleted ones. An archived task returns 404.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam.extend({ task: LOCATOR }) },
  responses: {
    200: { description: 'The subtasks.', content: { 'application/json': { schema: ListSubtasksOutputSchema } } },
    ...TASK_READ_ERRORS,
  },
});

export const listTaskActivityRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/tasks/{task}/activity',
  tags: ['Reads'],
  summary: 'Activity of a task',
  description:
    'From the oldest activity to the newest, with the actor and the field changes. Cursor pagination: the `nextCursor` is only valid for the activity of this task. An archived task returns 404.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ task: LOCATOR }),
    query: z.object({ cursor: Cursor.optional(), limit: Limit.optional().describe(`Items per page, from 1 to ${String(PAGE_LIMIT_MAX)} (default 50).`) }),
  },
  responses: {
    200: { description: 'The page of activity.', content: { 'application/json': { schema: ListTaskActivityOutputSchema } } },
    ...TASK_READ_ERRORS,
  },
});

export const myWorkRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/my-work',
  tags: ['Reads'],
  summary: 'My work: the week, grouped as overdue, open and done',
  description:
    'Workspace tasks (subtasks included) for the week from Sunday `weekStart` to Saturday (`weekEnd`), both inclusive, ' +
    'in three groups with no task in two: `overdue` (outside the closed group, due before the earlier of `weekStart` and `today`), ' +
    '`week` (outside the closed group, due in the week) and `done` (in the closed group, due in the week). ' +
    'Each group comes by due date, priority and id, up to 200 tasks, with the group total. ' +
    '`today` and `weekStart` are required: the API does not decide the time zone, so the caller sends its local date and ' +
    'the Sunday of the week to show. A `weekStart` that is not a Sunday is a validation error on `weekStart`.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    query: z.object({
      today: IsoDate.describe('The caller local date, YYYY-MM-DD.'),
      weekStart: IsoDate.describe('The Sunday that starts the week to show, YYYY-MM-DD.'),
    }),
  },
  responses: {
    200: { description: 'The week and its three groups, each with the items and the total.', content: { 'application/json': { schema: MyWorkOutputSchema } } },
    ...TASK_READ_ERRORS,
  },
});

function parseFilterParam(text: string): FilterGroup {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new DomainFailure(validation([{ path: ['filter'], code: 'invalid_json' }]));
  }
  const result = FilterGroup.safeParse(json);
  if (!result.success) {
    throw new DomainFailure(validation(result.error.issues.map((issue) => ({ path: ['filters', 'filter', ...issue.path.map(String)], code: issue.code }))));
  }
  return result.data;
}

export function listTasksHandler(deps: AppDeps): RouteHandler<typeof listTasksRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, listId } = c.req.valid('param');
    const { sort, priority, type, tag, assignee, showClosed, q, filter, today, cursor, limit } = c.req.valid('query');
    const filters: NonNullable<ListTasksInput['filters']> = {
      ...(priority === undefined ? {} : { priorities: priority }),
      ...(type === undefined ? {} : { taskTypes: type }),
      ...(assignee === undefined ? {} : { assigneeActorId: assignee }),
      ...(tag === undefined ? {} : { tagIds: tag }),
      ...(showClosed === undefined ? {} : { showClosed }),
      ...(q === undefined ? {} : { q }),
      ...(filter === undefined ? {} : { filter: parseFilterParam(filter) }),
    };
    const input: ListTasksInput = {
      listId,
      filters,
      ...(today === undefined ? {} : { today }),
      ...(sort === undefined ? {} : { sort }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    };
    return c.json(await deps.core.listTasks(await executionContext(deps, c, workspaceId), input), 200);
  };
}

export function listSubtasksHandler(deps: AppDeps): RouteHandler<typeof listSubtasksRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    return c.json(await deps.core.listSubtasks(ctx, task), 200);
  };
}

export function listTaskActivityHandler(deps: AppDeps): RouteHandler<typeof listTaskActivityRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const { cursor, limit } = c.req.valid('query');
    const ctx = await executionContext(deps, c, workspaceId);
    const page = {
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    };
    return c.json(await deps.core.listTaskActivity(ctx, task, page), 200);
  };
}

export function myWorkHandler(deps: AppDeps): RouteHandler<typeof myWorkRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { today, weekStart } = c.req.valid('query');
    return c.json(await deps.core.getMyWork(ctx, today, weekStart), 200);
  };
}
