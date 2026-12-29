import {
  ActorId,
  ListArchivedTasksOutput,
  TaskId,
  type ExecutionContextInput,
  type ListArchivedTasksInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { items, statuses, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, count, desc, eq, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { normalizeListArchivedInput } from '../domain/archive.ts';
import { parseContext } from '../../../shared/domain/index.ts';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { ArchivedCursorKey } from '../domain/cursor.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { microseconds } from '../../../shared/persistence/index.ts';
import { searchFilter } from './list-tasks.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { enrichSummaries } from '../../../shared/persistence/index.ts';
import { SUMMARY_COLUMNS } from '../../../shared/persistence/index.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';
import { ARCHIVED_BY_ACTOR_ID } from '../../../shared/persistence/index.ts';

const SUBTASK_COUNT = sql<number>`(
  select count(*)::int
  from ${tasks} as child_task
  inner join ${items} as child_item on child_item.workspace_id = child_task.workspace_id and child_item.id = child_task.item_id
  where child_task.workspace_id = ${items.workspaceId}
    and child_task.parent_task_id = ${items.id}
    and child_item.deleted_at is null
    and child_item.archived_at = ${items.archivedAt}
)`;

function archivedVisible(workspaceId: WorkspaceId): SQL | undefined {
  return and(
    eq(items.workspaceId, workspaceId),
    isNotNull(items.archivedAt),
    isNull(items.deletedAt),
    sql`not exists (
      select 1 from ${items} as parent_item
      where parent_item.workspace_id = ${tasks.workspaceId}
        and parent_item.id = ${tasks.parentTaskId}
        and parent_item.archived_at is not null
    )`,
  );
}

const Extra = z.object({ id: TaskId, archivedAt: z.date(), archivedStamp: z.string(), archivedByActorId: ActorId, subtaskCount: z.int().min(0) });
const Total = z.object({ total: z.int().min(0) });

export async function listArchivedTasks(db: Database, context: ExecutionContextInput, input: ListArchivedTasksInput): Promise<ListArchivedTasksOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.taskListArchived, spanAttributes(ctx, FEATURES.tasks), async () => {
    const query = normalizeListArchivedInput(input);
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const visible = archivedVisible(ctx.workspaceId);
      const [totalRow] = await tx
        .select({ total: count() })
        .from(items)
        .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
        .where(visible);
      const after =
        query.after === null ? undefined : sql`(${items.archivedAt}, ${items.id}) < (${query.after.c}::timestamptz, ${query.after.id}::uuid)`;
      const rows = await tx
        .select({
          ...SUMMARY_COLUMNS,
          archivedAt: items.archivedAt,
          archivedStamp: microseconds(items.archivedAt),
          archivedByActorId: ARCHIVED_BY_ACTOR_ID,
          subtaskCount: SUBTASK_COUNT,
        })
        .from(items)
        .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
        .innerJoin(statuses, and(eq(statuses.workspaceId, tasks.workspaceId), eq(statuses.id, tasks.statusId)))
        .where(and(visible, query.search === null ? undefined : searchFilter(query.search), after))
        .orderBy(desc(items.archivedAt), desc(items.id))
        .limit(query.limit + 1);
      const page = rows.slice(0, query.limit);
      const extras = page.map((row) => Extra.parse(row));
      const summaries = await enrichSummaries(tx, ctx.workspaceId, page);
      const last = extras.at(-1);
      const nextCursor =
        rows.length > query.limit && last !== undefined ? encodeCursor(query.queryHash, ArchivedCursorKey.parse({ c: last.archivedStamp, id: last.id })) : null;
      return ListArchivedTasksOutput.parse({
        items: extras.map((extra, index) => ({
          task: summaries[index],
          archivedAt: extra.archivedAt.toISOString(),
          archivedByActorId: extra.archivedByActorId,
          subtaskCount: extra.subtaskCount,
        })),
        nextCursor,
        total: Total.parse(totalRow).total,
      });
    });
  });
}
