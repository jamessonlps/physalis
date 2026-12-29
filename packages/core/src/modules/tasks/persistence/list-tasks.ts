import {
  ListTasksOutput,
  type ExecutionContextInput,
  type ListSort,
  type ListTasksInput,
  type TaskPriority,
  type WorkspaceId,
} from '@physalis/contracts';
import { itemTags, items, statuses, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext } from '../../../shared/domain/index.ts';
import { encodeCursor } from '../../../shared/domain/index.ts';
import type { ListCursorKey } from '../domain/cursor.ts';
import {
  listCursorKey,
  normalizeListTasksInput,
  type NormalizedListFilters,
  type NormalizedListTasks,
} from '../domain/list-tasks.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { assertListInReadScope, readTokenScope } from '../../../shared/persistence/index.ts';
import { assertListRecorded } from '../../hierarchy/index.ts';
import { compileListFilter } from './list-filter.ts';
import { GROUP_RANK, PRIORITY_RANK } from './ranks.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { enrichSummaries } from '../../../shared/persistence/index.ts';
import { countFrom, SUMMARY_COLUMNS, visibleTask } from '../../../shared/persistence/index.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';

export const NO_DUE_DATE = sql<number>`(case when ${tasks.dueDate} is null then 1 else 0 end)`;
export const DUE_DATE_KEY = sql<string>`coalesce(${tasks.dueDate}, date '0001-01-01')`;

const STATUS_POSITION = sql`${statuses.position}`;
const STATUS_ID = sql`${statuses.id}`;
const TASK_POSITION = sql`${tasks.position}`;
const TASK_ID = sql`${items.id}`;

function orderColumns(sort: ListSort): SQL[] {
  switch (sort) {
    case 'manual':
      return [GROUP_RANK, STATUS_POSITION, STATUS_ID, TASK_POSITION, TASK_ID];
    case 'due':
      return [GROUP_RANK, STATUS_POSITION, STATUS_ID, NO_DUE_DATE, DUE_DATE_KEY, TASK_POSITION, TASK_ID];
    case 'priority':
      return [GROUP_RANK, STATUS_POSITION, STATUS_ID, PRIORITY_RANK, TASK_POSITION, TASK_ID];
  }
}

interface KeyPart {
  readonly column: SQL;
  readonly value: SQL;
}

const bytes = (value: string): SQL => sql`${value}::text collate "C"`;

function statusParts(key: { g: number; sp: string; si: string }): KeyPart[] {
  return [
    { column: GROUP_RANK, value: sql`${key.g}::int` },
    { column: STATUS_POSITION, value: bytes(key.sp) },
    { column: STATUS_ID, value: sql`${key.si}::uuid` },
  ];
}

function taskParts(key: { tp: string; id: string }): KeyPart[] {
  return [
    { column: TASK_POSITION, value: bytes(key.tp) },
    { column: TASK_ID, value: sql`${key.id}::uuid` },
  ];
}

function keyParts(key: ListCursorKey): KeyPart[] {
  switch (key.s) {
    case 'manual':
      return [...statusParts(key), ...taskParts(key)];
    case 'due':
      return [
        ...statusParts(key),
        { column: NO_DUE_DATE, value: sql`${key.dn}::int` },
        { column: DUE_DATE_KEY, value: sql`${key.dv}::date` },
        ...taskParts(key),
      ];
    case 'priority':
      return [...statusParts(key), { column: PRIORITY_RANK, value: sql`${key.pr}::int` }, ...taskParts(key)];
  }
}

function afterKey(key: ListCursorKey | null): SQL | undefined {
  if (key === null) return undefined;
  const parts = keyParts(key);
  return sql`(${sql.join(
    parts.map((part) => part.column),
    sql`, `,
  )}) > (${sql.join(
    parts.map((part) => part.value),
    sql`, `,
  )})`;
}

export function priorityFilter(priorities: NonNullable<NormalizedListFilters['priorities']>): SQL | undefined {
  const named = priorities.filter((priority): priority is TaskPriority => priority !== 'none');
  return or(
    named.length === 0 ? undefined : inArray(tasks.priority, named),
    priorities.includes('none') ? isNull(tasks.priority) : undefined,
  );
}

export function tagFilter(tagIds: NonNullable<NormalizedListFilters['tagIds']>): SQL {
  return sql`exists (select 1 from ${itemTags} where ${itemTags.workspaceId} = ${items.workspaceId} and ${itemTags.itemId} = ${items.id} and ${inArray(itemTags.tagId, [...tagIds])})`;
}

export function searchFilter(search: NonNullable<NormalizedListFilters['search']>): SQL | undefined {
  return or(
    search.exactRef === null ? undefined : eq(items.ref, search.exactRef),
    sql`public.unaccent(lower(${items.title})) like '%' || public.unaccent(lower(${search.likeText}::text)) || '%' escape '\\'`,
  );
}

function listConditions(workspaceId: WorkspaceId, query: NormalizedListTasks, advanced: SQL | undefined): (SQL | undefined)[] {
  const { filters } = query;
  return [
    visibleTask(workspaceId),
    eq(tasks.listId, query.listId),
    isNull(tasks.parentTaskId),
    filters.showClosed ? undefined : ne(statuses.group, 'closed'),
    filters.priorities === null ? undefined : priorityFilter(filters.priorities),
    filters.taskTypes === null ? undefined : inArray(tasks.taskType, [...filters.taskTypes]),
    filters.assigneeActorId === null ? undefined : eq(tasks.assigneeActorId, filters.assigneeActorId),
    filters.tagIds === null ? undefined : tagFilter(filters.tagIds),
    filters.search === null ? undefined : searchFilter(filters.search),
    advanced,
  ];
}

const Total = z.object({ total: z.int().min(0) });

export async function listTasks(
  db: Database,
  context: ExecutionContextInput,
  input: ListTasksInput,
): Promise<ListTasksOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.taskList, spanAttributes(ctx, FEATURES.tasks), async () => {
    const query = normalizeListTasksInput(input);
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const scope = await readTokenScope(tx, ctx);
      await assertListRecorded(tx, ctx.workspaceId, query.listId);
      await assertListInReadScope(tx, ctx.workspaceId, scope, query.listId);
      const advanced =
        query.filters.advanced === null ? undefined : await compileListFilter(tx, ctx.workspaceId, query.filters.advanced, query.today);
      const conditions = listConditions(ctx.workspaceId, query, advanced);
      const [totalRow] = await countFrom(tx).where(and(...conditions));
      const rows = await tx
        .select({
          ...SUMMARY_COLUMNS,
          g: GROUP_RANK,
          sp: statuses.position,
          si: statuses.id,
          dn: NO_DUE_DATE,
          dv: sql<string>`(${DUE_DATE_KEY})::text`,
          pr: PRIORITY_RANK,
          tp: tasks.position,
        })
        .from(items)
        .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
        .innerJoin(statuses, and(eq(statuses.workspaceId, tasks.workspaceId), eq(statuses.id, tasks.statusId)))
        .where(and(...conditions, afterKey(query.after)))
        .orderBy(...orderColumns(query.sort).map((column) => asc(column)))
        .limit(query.limit + 1);
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      const nextCursor =
        rows.length > query.limit && last !== undefined ? encodeCursor(query.queryHash, listCursorKey(query.sort, last)) : null;
      return ListTasksOutput.parse({
        items: await enrichSummaries(tx, ctx.workspaceId, page),
        nextCursor,
        total: Total.parse(totalRow).total,
      });
    });
  });
}
