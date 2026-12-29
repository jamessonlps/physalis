import {
  ActorId,
  DeleteTaskResponse,
  DocId,
  DocLocation,
  DocRef,
  TaskSummary,
  ListId,
  ListTrashOutput,
  PurgeTrashedTaskResponse,
  RestoreFromTrashResponse,
  StatusGroup,
  StatusId,
  TaskId,
  TaskRef,
  TRASH_RETENTION_DAYS,
  type DeleteTaskInput,
  type ExecutionContext,
  type ExecutionContextInput,
  type ListTrashInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, docs, folders, items, lists, spaces, statuses, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { aliasedTable, and, asc, count, desc, eq, inArray, isNotNull, ne, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { ArchivedCursorKey } from '../domain/cursor.ts';
import type { DeleteTaskResult, PurgeTrashedTaskResult, RestoreFromTrashResult } from '../domain/results.ts';
import { parseContext } from '../../../shared/domain/index.ts';
import {
  DELETE_TASK_OPERATION,
  mergeTrashPage,
  normalizeDeleteTaskInput,
  normalizeListTrashInput,
  normalizeTrashTaskInput,
  planDeleteTask,
  planPurgeTrashedTask,
  planRestoreFromTrash,
  PURGE_TRASHED_TASK_OPERATION,
  RESTORE_FROM_TRASH_OPERATION,
  statusAfterRestore,
  trashDaysLeft,
  trashPurgeAt,
  type DeletingRow,
  type NormalizedDeleteTask,
  type NormalizedTrashTask,
  type TrashKey,
  type TrashRow,
} from '../domain/trash.ts';
import { assertUserActor } from '../../../shared/persistence/index.ts';
import { folderPathArchived, microseconds } from '../../../shared/persistence/index.ts';
import { enqueueIndexing, resolveIndexingQueue, type IndexingQueue, type IndexingSource } from '../../../shared/persistence/index.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { refreshReminderTimes } from '../../reminders/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import { lockListsInOrder, taskIdIn, taskOrChildOf } from './task-places.ts';
import { enrichSummaries } from '../../../shared/persistence/index.ts';
import { SUMMARY_COLUMNS } from '../../../shared/persistence/index.ts';
import { purgeTasks } from './trash-purge.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const TaskRow = z.object({
  id: TaskId,
  ref: TaskRef,
  listId: ListId,
  statusId: StatusId,
  parentTaskId: TaskId.nullable(),
  revision: z.int().min(1),
  deleted: z.boolean(),
  deletedAt: z.date().nullable(),
  deletedStamp: z.string().nullable(),
  expired: z.boolean(),
});
type TaskRow = z.infer<typeof TaskRow>;

const EXPIRED = sql<boolean>`coalesce(${items.deletedAt} <= now() - make_interval(days => ${TRASH_RETENTION_DAYS}), false)`;

async function readRows(tx: Transaction, workspaceId: WorkspaceId, condition: SQL, lock: boolean): Promise<TaskRow[]> {
  const query = tx
    .select({
      id: items.id,
      ref: items.ref,
      listId: tasks.listId,
      statusId: tasks.statusId,
      parentTaskId: tasks.parentTaskId,
      revision: items.revision,
      deleted: sql<boolean>`${items.deletedAt} is not null`,
      deletedAt: items.deletedAt,
      deletedStamp: microseconds(items.deletedAt),
      expired: EXPIRED,
    })
    .from(tasks)
    .innerJoin(items, and(eq(items.workspaceId, tasks.workspaceId), eq(items.id, tasks.itemId)))
    .where(and(eq(tasks.workspaceId, workspaceId), condition))
    .orderBy(asc(items.id));
  const rows = lock ? await query.for('no key update') : await query;
  return rows.map((row) => TaskRow.parse(row));
}

async function lockFamily(tx: Transaction, workspaceId: WorkspaceId, taskId: string, withParent: boolean): Promise<TaskRow[]> {
  await lockWorkspaceStructure(tx, workspaceId);
  const located = await readRows(tx, workspaceId, taskIdIn([taskId]), false);
  await lockListsInOrder(tx, workspaceId, located.map((row) => row.listId));
  const parents = withParent ? located.flatMap((row) => (row.parentTaskId === null ? [] : [row.parentTaskId])) : [];
  return readRows(tx, workspaceId, taskOrChildOf([taskId, ...parents], [taskId]), true);
}

const DeletedRow = z.object({ id: TaskId, revision: z.int().min(2), deletedAt: z.date() });
const RestoredRow = z.object({ id: TaskId, revision: z.int().min(2) });

export function deleteTaskOutcome(db: Database, context: ExecutionContextInput, taskId: string, input: DeleteTaskInput, idempotencyKey: string): Promise<DeleteTaskResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.taskDelete,
      operation: DELETE_TASK_OPERATION,
      normalize: () => normalizeDeleteTaskInput(taskId, input),
      responseSchema: DeleteTaskResponse,
      run: (tx, ctx, request, traceId) => deleteInTransaction(tx, ctx, request, traceId),
    },
    FEATURES.tasks,
  );
}

async function deleteInTransaction(tx: Transaction, ctx: ExecutionContext, request: NormalizedDeleteTask, traceId: string | null): Promise<DeleteTaskResponse> {
  const locked = await lockFamily(tx, ctx.workspaceId, request.taskId, false);
  const rows: DeletingRow[] = locked.map((row) => ({ id: row.id, ref: row.ref, parentTaskId: row.parentTaskId, revision: row.revision, deleted: row.deleted }));
  const plan = planDeleteTask(request, rows);
  const bumped = await tx
    .update(items)
    .set({ deletedAt: sql`now()`, deletedByActorId: ctx.actorId, revision: sql`${items.revision} + 1`, updatedAt: sql`now()` })
    .where(and(eq(items.workspaceId, ctx.workspaceId), inArray(items.id, plan.map((task) => task.id))))
    .returning({ id: items.id, revision: items.revision, deletedAt: items.deletedAt });
  const after = new Map(bumped.map((row) => DeletedRow.parse(row)).map((row) => [row.id, row]));
  const deleted = plan.map((task) => ({ task, done: DeletedRow.parse(after.get(task.id)) }));
  await tx.insert(activity).values(
    deleted.map(({ task, done }) => ({
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      operation: DELETE_TASK_OPERATION,
      itemId: task.id,
      before: { deletedAt: null },
      after: { deletedAt: done.deletedAt.toISOString() },
      revision: done.revision,
      traceId,
      sessionId: null,
    })),
  );
  await refreshReminderTimes(tx, ctx.workspaceId, plan.map((task) => task.id));
  const first = DeletedRow.parse(after.get(request.taskId));
  return DeleteTaskResponse.parse({
    deletedAt: first.deletedAt.toISOString(),
    deleted: deleted.map(({ task, done }) => ({ id: task.id, ref: task.ref, parentTaskId: task.parentTaskId, revision: done.revision })),
  });
}

function trashRow(row: TaskRow): TrashRow {
  return { id: row.id, ref: row.ref, parentTaskId: row.parentTaskId, revision: row.revision, deletedStamp: row.deletedStamp, expired: row.expired };
}

const Place = z.object({ available: z.boolean() });
const StatusOfList = z.object({ id: StatusId, listId: ListId, group: StatusGroup, position: z.string() });

export async function restoreFromTrashOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  idempotencyKey: string,
  indexingSource: IndexingSource | null = null,
): Promise<RestoreFromTrashResult> {
  const indexing = await resolveIndexingQueue(indexingSource);
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.taskRestoreFromTrash,
      operation: RESTORE_FROM_TRASH_OPERATION,
      normalize: () => normalizeTrashTaskInput(taskId),
      responseSchema: RestoreFromTrashResponse,
      run: (tx, ctx, request, traceId) => restoreInTransaction(tx, ctx, request, traceId, indexing),
    },
    FEATURES.tasks,
  );
}

async function restoreInTransaction(tx: Transaction, ctx: ExecutionContext, request: NormalizedTrashTask, traceId: string | null, indexing: IndexingQueue | null): Promise<RestoreFromTrashResponse> {
  const locked = await lockFamily(tx, ctx.workspaceId, request.taskId, true);
  const places = await tx
    .select({ available: sql<boolean>`(${lists.archivedAt} is null and ${spaces.archivedAt} is null and not ${folderPathArchived(folders.pathIds)})` })
    .from(tasks)
    .innerJoin(lists, and(eq(lists.workspaceId, tasks.workspaceId), eq(lists.id, tasks.listId)))
    .innerJoin(spaces, and(eq(spaces.workspaceId, lists.workspaceId), eq(spaces.id, lists.spaceId)))
    .leftJoin(folders, and(eq(folders.workspaceId, lists.workspaceId), eq(folders.id, lists.folderId)))
    .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.itemId, request.taskId)));
  const plan = planRestoreFromTrash(request, locked.map(trashRow), places.every((place) => Place.parse(place).available));
  const listIds = [...new Set(locked.map((row) => row.listId))];
  const listStatuses = (
    await tx
      .select({ id: statuses.id, listId: statuses.listId, group: statuses.group, position: statuses.position })
      .from(statuses)
      .where(and(eq(statuses.workspaceId, ctx.workspaceId), inArray(statuses.listId, listIds)))
  ).map((row) => StatusOfList.parse(row));
  const byId = new Map(locked.map((row) => [row.id, row]));
  for (const task of plan.tasks) {
    const row = TaskRow.parse(byId.get(task.id));
    const next = statusAfterRestore(row.statusId, listStatuses.filter((status) => status.listId === row.listId));
    await tx
      .update(tasks)
      .set({ statusId: next })
      .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.itemId, task.id), ne(tasks.statusId, next)));
  }
  const bumped = await tx
    .update(items)
    .set({ deletedAt: null, deletedByActorId: null, revision: sql`${items.revision} + 1`, updatedAt: sql`now()` })
    .where(and(eq(items.workspaceId, ctx.workspaceId), inArray(items.id, plan.tasks.map((task) => task.id))))
    .returning({ id: items.id, revision: items.revision });
  const after = new Map(bumped.map((row) => RestoredRow.parse(row)).map((row) => [row.id, row.revision]));
  const restored = plan.tasks.map((task) => ({ task, revision: RestoredRow.shape.revision.parse(after.get(task.id)), deletedAt: z.date().parse(TaskRow.parse(byId.get(task.id)).deletedAt).toISOString() }));
  await tx.insert(activity).values(
    restored.map(({ task, revision, deletedAt: was }) => ({
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      operation: RESTORE_FROM_TRASH_OPERATION,
      itemId: task.id,
      before: { deletedAt: was },
      after: { deletedAt: null },
      revision,
      traceId,
      sessionId: null,
    })),
  );
  const ids = plan.tasks.map((task) => task.id);
  await refreshReminderTimes(tx, ctx.workspaceId, ids);
  await enqueueIndexing(tx, indexing, ctx.workspaceId, ids);
  return RestoreFromTrashResponse.parse({
    restored: restored.map(({ task, revision }) => ({ id: task.id, ref: task.ref, parentTaskId: task.parentTaskId, revision })),
  });
}

export function purgeTrashedTaskOutcome(db: Database, context: ExecutionContextInput, taskId: string, idempotencyKey: string): Promise<PurgeTrashedTaskResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.taskPurge,
      operation: PURGE_TRASHED_TASK_OPERATION,
      normalize: () => normalizeTrashTaskInput(taskId),
      responseSchema: PurgeTrashedTaskResponse,
      run: async (tx, ctx, request) => {
        const locked = await lockFamily(tx, ctx.workspaceId, request.taskId, false);
        const plan = planPurgeTrashedTask(request, locked.map(trashRow));
        const purged = await purgeTasks(tx, ctx.workspaceId, plan.tasks.map((task) => task.id), ctx.actorId);
        return PurgeTrashedTaskResponse.parse({ purged: purged.map((row) => ({ id: row.id, ref: row.ref })) });
      },
    },
    FEATURES.tasks,
  );
}

function trashVisible(workspaceId: WorkspaceId): SQL | undefined {
  return and(
    eq(items.workspaceId, workspaceId),
    isNotNull(items.deletedAt),
    sql`${items.deletedAt} > now() - make_interval(days => ${TRASH_RETENTION_DAYS})`,
    sql`not exists (
      select 1 from ${items} as parent_item
      where parent_item.workspace_id = ${tasks.workspaceId}
        and parent_item.id = ${tasks.parentTaskId}
        and parent_item.deleted_at = ${items.deletedAt}
    )`,
  );
}

const TRASH_SUBTASK_COUNT = sql<number>`(
  select count(*)::int
  from ${tasks} as child_task
  inner join ${items} as child_item on child_item.workspace_id = child_task.workspace_id and child_item.id = child_task.item_id
  where child_task.workspace_id = ${items.workspaceId}
    and child_task.parent_task_id = ${items.id}
    and child_item.deleted_at = ${items.deletedAt}
)`;

const Extra = z.object({
  id: TaskId,
  deletedAt: z.date(),
  deletedByActorId: ActorId,
  subtaskCount: z.int().min(0),
  listName: z.string(),
  folderName: z.string().nullable(),
  spaceName: z.string(),
  available: z.boolean(),
});
const DocExtra = z.object({
  id: DocId,
  ref: DocRef,
  title: z.string(),
  deletedAt: z.date(),
  deletedByActorId: ActorId,
  spaceId: z.uuid().nullable(),
  folderId: z.uuid().nullable(),
  listId: z.uuid().nullable(),
  spaceName: z.string(),
  folderName: z.string().nullable(),
  listName: z.string().nullable(),
  available: z.boolean(),
  archived: z.boolean(),
});
const KeyRow = z.object({ id: z.uuid(), deletedStamp: z.string() });
const Total = z.object({ total: z.int().min(0) });
const Clock = z.object({ now: z.string() });

function docTrashVisible(workspaceId: WorkspaceId): SQL | undefined {
  return and(
    eq(items.workspaceId, workspaceId),
    eq(items.type, 'doc'),
    isNotNull(items.deletedAt),
    sql`${items.deletedAt} > now() - make_interval(days => ${TRASH_RETENTION_DAYS})`,
  );
}

const docList = aliasedTable(lists, 'doc_list');
const docFolder = aliasedTable(folders, 'doc_folder');
const docSpace = aliasedTable(spaces, 'doc_space');

function docLocationOf(row: { readonly spaceId: string | null; readonly folderId: string | null; readonly listId: string | null }): DocLocation {
  if (row.spaceId !== null) return DocLocation.parse({ kind: 'space', id: row.spaceId });
  if (row.folderId !== null) return DocLocation.parse({ kind: 'folder', id: row.folderId });
  return DocLocation.parse({ kind: 'list', id: row.listId });
}

async function trashKeys(tx: Transaction, kind: 'task' | 'doc', visible: SQL | undefined, after: SQL | undefined, limit: number): Promise<TrashKey[]> {
  const query = tx.select({ id: items.id, deletedStamp: microseconds(items.deletedAt) }).from(items);
  const joined =
    kind === 'task'
      ? query.innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
      : query.innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)));
  const rows = await joined
    .where(and(visible, after))
    .orderBy(desc(items.deletedAt), desc(items.id))
    .limit(limit + 1);
  return rows.map((row) => ({ kind, ...KeyRow.parse(row) }));
}

async function trashedDocs(tx: Transaction, workspaceId: WorkspaceId, ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, z.infer<typeof DocExtra>>();
  const rows = await tx
    .select({
      id: items.id,
      ref: items.ref,
      title: items.title,
      deletedAt: items.deletedAt,
      deletedByActorId: sql<string>`coalesce(${items.deletedByActorId}, ${items.authorActorId})`,
      spaceId: docs.spaceId,
      folderId: docs.folderId,
      listId: docs.listId,
      spaceName: docSpace.name,
      folderName: docFolder.name,
      listName: docList.name,
      available: sql<boolean>`(${docSpace.archivedAt} is null and not ${folderPathArchived(docFolder.pathIds)} and (${docList.id} is null or ${docList.archivedAt} is null))`,
      archived: sql<boolean>`${items.archivedAt} is not null`,
    })
    .from(items)
    .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .leftJoin(docList, and(eq(docList.workspaceId, docs.workspaceId), eq(docList.id, docs.listId)))
    .leftJoin(docFolder, and(eq(docFolder.workspaceId, docs.workspaceId), sql`${docFolder.id} = coalesce(${docs.folderId}, ${docList.folderId})`))
    .innerJoin(docSpace, and(eq(docSpace.workspaceId, docs.workspaceId), sql`${docSpace.id} = coalesce(${docs.spaceId}, ${docList.spaceId}, ${docFolder.spaceId})`))
    .where(and(eq(items.workspaceId, workspaceId), inArray(items.id, [...ids])));
  return new Map(rows.map((row) => DocExtra.parse(row)).map((row) => [row.id, row]));
}

async function trashedTasks(tx: Transaction, workspaceId: WorkspaceId, ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, { readonly extra: z.infer<typeof Extra>; readonly summary: unknown }>();
  const rows = await tx
    .select({
      ...SUMMARY_COLUMNS,
      deletedAt: items.deletedAt,
      deletedByActorId: sql<string>`coalesce(${items.deletedByActorId}, ${items.authorActorId})`,
      subtaskCount: TRASH_SUBTASK_COUNT,
      listName: lists.name,
      folderName: folders.name,
      spaceName: spaces.name,
      available: sql<boolean>`(${lists.archivedAt} is null and ${spaces.archivedAt} is null and not ${folderPathArchived(folders.pathIds)})`,
    })
    .from(items)
    .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .innerJoin(statuses, and(eq(statuses.workspaceId, tasks.workspaceId), eq(statuses.id, tasks.statusId)))
    .innerJoin(lists, and(eq(lists.workspaceId, tasks.workspaceId), eq(lists.id, tasks.listId)))
    .innerJoin(spaces, and(eq(spaces.workspaceId, lists.workspaceId), eq(spaces.id, lists.spaceId)))
    .leftJoin(folders, and(eq(folders.workspaceId, lists.workspaceId), eq(folders.id, lists.folderId)))
    .where(and(eq(items.workspaceId, workspaceId), inArray(items.id, [...ids])))
    .orderBy(asc(items.id));
  const summaries = await enrichSummaries(tx, workspaceId, rows);
  return new Map(rows.map((row, index) => [Extra.parse(row).id, { extra: Extra.parse(row), summary: summaries[index] }]));
}

export async function listTrash(db: Database, context: ExecutionContextInput, input: ListTrashInput): Promise<ListTrashOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.taskListTrash, spanAttributes(ctx, FEATURES.tasks), async () => {
    const query = normalizeListTrashInput(input);
    return inTransaction(db, async (tx) => {
      await assertUserActor(tx, ctx);
      const visible = trashVisible(ctx.workspaceId);
      const docVisible = docTrashVisible(ctx.workspaceId);
      const [taskTotal] = await tx
        .select({ total: count() })
        .from(items)
        .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
        .where(visible);
      const [docTotal] = await tx
        .select({ total: count() })
        .from(items)
        .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
        .where(docVisible);
      const clock = await tx.execute(sql`select to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as now`);
      const now = new Date(Clock.parse(clock.rows[0]).now);
      const after = query.after === null ? undefined : sql`(${items.deletedAt}, ${items.id}) < (${query.after.c}::timestamptz, ${query.after.id}::uuid)`;
      const { page, hasMore } = mergeTrashPage(
        await trashKeys(tx, 'task', visible, after, query.limit),
        await trashKeys(tx, 'doc', docVisible, after, query.limit),
        query.limit,
      );
      const taskData = await trashedTasks(tx, ctx.workspaceId, page.filter((key) => key.kind === 'task').map((key) => key.id));
      const docData = await trashedDocs(tx, ctx.workspaceId, page.filter((key) => key.kind === 'doc').map((key) => key.id));
      const last = page.at(-1);
      const nextCursor = hasMore && last !== undefined ? encodeCursor(query.queryHash, ArchivedCursorKey.parse({ c: last.deletedStamp, id: last.id })) : null;
      return ListTrashOutput.parse({
        items: page.map((key) => {
          if (key.kind === 'doc') {
            const doc = DocExtra.parse(docData.get(key.id));
            return {
              kind: 'doc',
              doc: { id: doc.id, ref: doc.ref, title: doc.title },
              deletedAt: doc.deletedAt.toISOString(),
              deletedByActorId: doc.deletedByActorId,
              purgeAt: trashPurgeAt(doc.deletedAt).toISOString(),
              daysLeft: trashDaysLeft(doc.deletedAt, now),
              origin: { location: docLocationOf(doc), spaceName: doc.spaceName, folderName: doc.folderName, listName: doc.listName, available: doc.available },
              archived: doc.archived,
            };
          }
          const found = taskData.get(key.id);
          const extra = Extra.parse(found?.extra);
          const summary = TaskSummary.parse(found?.summary);
          return {
            kind: 'task',
            task: summary,
            deletedAt: extra.deletedAt.toISOString(),
            deletedByActorId: extra.deletedByActorId,
            purgeAt: trashPurgeAt(extra.deletedAt).toISOString(),
            daysLeft: trashDaysLeft(extra.deletedAt, now),
            origin: { listId: summary.listId, listName: extra.listName, folderName: extra.folderName, spaceName: extra.spaceName, available: extra.available },
            subtaskCount: extra.subtaskCount,
          };
        }),
        nextCursor,
        total: Total.parse(taskTotal).total + Total.parse(docTotal).total,
      });
    });
  });
}
