import { FindTasksInput, FindTasksItem, FindTasksOutput, notFound, type ExecutionContextInput, type WorkspaceId } from '@physalis/contracts';
import { actors, folders, items, lists, spaces, statuses, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, count, desc, eq, gte, inArray, isNull, lt, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { DomainFailure, encodeCursor, parseContext, parseOrFail, type ReadScope } from '../../../shared/domain/index.ts';
import {
  assertActorInWorkspace,
  enrichSummaries,
  FEATURES,
  inTransaction,
  listIdsInScope,
  folderPathNames,
  listInScope,
  microseconds,
  scopeFromSource,
  spanAttributes,
  SUMMARY_COLUMNS,
  visibleTask,
  type ReadScopeSource,
} from '../../../shared/persistence/index.ts';
import { joinListPath } from '../../hierarchy/index.ts';
import type { FindTasksCursorKey } from '../domain/cursor.ts';
import { findTasksCursorKey, normalizeFindTasksInput, type FindTasksAssignees, type FindTasksDueCondition, type NormalizedFindTasks } from '../domain/find-tasks.ts';
import { DUE_DATE_KEY, NO_DUE_DATE, priorityFilter, tagFilter } from './list-tasks.ts';
import { PRIORITY_RANK } from './ranks.ts';

const TASK_ID = sql`${items.id}`;
const UPDATED_AT = sql`${items.updatedAt}`;
const CREATED_AT = sql`${items.createdAt}`;

function orderOf(sort: NormalizedFindTasks['sort']): { readonly columns: SQL[]; readonly direction: 'asc' | 'desc' } {
  switch (sort) {
    case 'due':
      return { columns: [NO_DUE_DATE, DUE_DATE_KEY, PRIORITY_RANK, TASK_ID], direction: 'asc' };
    case 'priority':
      return { columns: [PRIORITY_RANK, NO_DUE_DATE, DUE_DATE_KEY, TASK_ID], direction: 'asc' };
    case 'updated':
      return { columns: [UPDATED_AT, TASK_ID], direction: 'desc' };
    case 'created':
      return { columns: [CREATED_AT, TASK_ID], direction: 'desc' };
  }
}

function keyValues(key: FindTasksCursorKey): SQL[] {
  switch (key.s) {
    case 'due':
      return [sql`${key.dn}::int`, sql`${key.dv}::date`, sql`${key.pr}::int`, sql`${key.id}::uuid`];
    case 'priority':
      return [sql`${key.pr}::int`, sql`${key.dn}::int`, sql`${key.dv}::date`, sql`${key.id}::uuid`];
    case 'updated':
    case 'created':
      return [sql`${key.c}::timestamptz`, sql`${key.id}::uuid`];
  }
}

function afterKey(key: FindTasksCursorKey | null, sort: NormalizedFindTasks['sort']): SQL | undefined {
  if (key === null) return undefined;
  const { columns, direction } = orderOf(sort);
  const operator = direction === 'asc' ? sql.raw('>') : sql.raw('<');
  return sql`(${sql.join(columns, sql`, `)}) ${operator} (${sql.join(keyValues(key), sql`, `)})`;
}

function statusCondition(query: NormalizedFindTasks): SQL | undefined {
  if (query.statusGroups !== null) return inArray(statuses.group, [...query.statusGroups]);
  return query.includeClosed ? undefined : ne(statuses.group, 'closed');
}

function assigneeCondition(assignees: FindTasksAssignees): SQL | undefined {
  return or(assignees.actorIds.length === 0 ? undefined : inArray(tasks.assigneeActorId, [...assignees.actorIds]), assignees.none ? isNull(tasks.assigneeActorId) : undefined);
}

function dueConditions(due: FindTasksDueCondition, today: string): (SQL | undefined)[] {
  return [
    due.from === null ? undefined : gte(tasks.dueDate, due.from),
    due.to === null ? undefined : lte(tasks.dueDate, due.to),
    due.overdue ? and(lt(tasks.dueDate, today), ne(statuses.group, 'closed')) : undefined,
    due.none ? isNull(tasks.dueDate) : undefined,
  ];
}

function findConditions(workspaceId: WorkspaceId, query: NormalizedFindTasks, scope: ReadScope): (SQL | undefined)[] {
  return [
    visibleTask(workspaceId),
    listInScope(workspaceId, scope),
    query.listIds === null ? undefined : inArray(tasks.listId, [...query.listIds]),
    query.topLevelOnly ? isNull(tasks.parentTaskId) : undefined,
    statusCondition(query),
    query.assignees === null ? undefined : assigneeCondition(query.assignees),
    query.priorities === null ? undefined : priorityFilter(query.priorities),
    query.taskTypes === null ? undefined : inArray(tasks.taskType, [...query.taskTypes]),
    query.tagIds === null ? undefined : tagFilter(query.tagIds),
    ...(query.due === null ? [] : dueConditions(query.due, query.today)),
    query.updatedFrom === null ? undefined : gte(items.updatedAt, new Date(query.updatedFrom)),
    query.updatedBefore === null ? undefined : lt(items.updatedAt, new Date(query.updatedBefore)),
  ];
}

const Where = z.object({
  statusName: z.string(),
  assigneeName: z.string().nullable(),
  listName: z.string(),
  spaceName: z.string(),
  folderNames: z.array(z.string()),
});
const Total = z.object({ total: z.int().min(0) });

export async function findTasks(db: Database, context: ExecutionContextInput, input: FindTasksInput, scope: ReadScopeSource): Promise<FindTasksOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.taskList, spanAttributes(ctx, FEATURES.tasks), async () => {
    parseOrFail(FindTasksInput, input);
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const reader = await scopeFromSource(scope, tx, ctx);
      const query = normalizeFindTasksInput(input, reader.roots);
      if (query.listIds !== null) {
        const reached = await listIdsInScope(tx, ctx.workspaceId, reader, query.listIds);
        if (query.listIds.some((listId) => !reached.has(listId.toLowerCase()))) throw new DomainFailure(notFound('list'));
      }
      const conditions = findConditions(ctx.workspaceId, query, reader);
      const { columns, direction } = orderOf(query.sort);
      const [totalRow] = await tx
        .select({ total: count() })
        .from(items)
        .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
        .innerJoin(statuses, and(eq(statuses.workspaceId, tasks.workspaceId), eq(statuses.id, tasks.statusId)))
        .innerJoin(lists, and(eq(lists.workspaceId, tasks.workspaceId), eq(lists.id, tasks.listId)))
        .innerJoin(spaces, and(eq(spaces.workspaceId, lists.workspaceId), eq(spaces.id, lists.spaceId)))
        .leftJoin(folders, and(eq(folders.workspaceId, lists.workspaceId), eq(folders.id, lists.folderId)))
        .leftJoin(actors, and(eq(actors.workspaceId, tasks.workspaceId), eq(actors.id, tasks.assigneeActorId)))
        .where(and(...conditions));
      const rows = await tx
        .select({
          ...SUMMARY_COLUMNS,
          statusName: statuses.name,
          assigneeName: actors.name,
          listName: lists.name,
          spaceName: spaces.name,
          folderNames: folderPathNames(folders.pathIds),
          dn: NO_DUE_DATE,
          dv: sql<string>`(${DUE_DATE_KEY})::text`,
          pr: PRIORITY_RANK,
          uc: microseconds(items.updatedAt),
          cc: microseconds(items.createdAt),
        })
        .from(items)
        .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
        .innerJoin(statuses, and(eq(statuses.workspaceId, tasks.workspaceId), eq(statuses.id, tasks.statusId)))
        .innerJoin(lists, and(eq(lists.workspaceId, tasks.workspaceId), eq(lists.id, tasks.listId)))
        .innerJoin(spaces, and(eq(spaces.workspaceId, lists.workspaceId), eq(spaces.id, lists.spaceId)))
        .leftJoin(folders, and(eq(folders.workspaceId, lists.workspaceId), eq(folders.id, lists.folderId)))
        .leftJoin(actors, and(eq(actors.workspaceId, tasks.workspaceId), eq(actors.id, tasks.assigneeActorId)))
        .where(and(...conditions, afterKey(query.after, query.sort)))
        .orderBy(...columns.map((column) => (direction === 'asc' ? asc(column) : desc(column))))
        .limit(query.limit + 1);
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      const nextCursor = rows.length > query.limit && last !== undefined ? encodeCursor(query.queryHash, findTasksCursorKey(query.sort, last)) : null;
      const summaries = await enrichSummaries(tx, ctx.workspaceId, page);
      const places = page.map((row) => {
        const place = Where.parse(row);
        return { listPath: joinListPath(place.spaceName, place.folderNames, place.listName), statusName: place.statusName, assigneeName: place.assigneeName };
      });
      return FindTasksOutput.parse({
        items: summaries.map((summary, index) => FindTasksItem.parse({ ...summary, ...places[index] })),
        nextCursor,
        total: Total.parse(totalRow).total,
      });
    });
  });
}
