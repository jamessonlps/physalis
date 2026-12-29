import {
  ArchiveTasksResponse,
  ListId,
  RestoreTasksResponse,
  TaskId,
  TaskRef,
  notFound,
  type ArchiveTasksInput,
  type ExecutionContext,
  type ExecutionContextInput,
  type RestoreTasksInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, items, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES } from '@physalis/telemetry';
import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  ARCHIVE_TASK_OPERATION,
  normalizeArchiveTasksInput,
  normalizeRestoreTasksInput,
  planArchiveTasks,
  planRestoreTasks,
  requestIndexOf,
  RESTORE_TASK_OPERATION,
  type ArchivingRow,
  type NormalizedArchiveTasks,
  type NormalizedRestoreTasks,
  type RestoringRow,
} from '../domain/archive.ts';
import type { ArchiveTasksResult, RestoreTasksResult } from '../domain/results.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import { lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import { lockListsInOrder, taskIdIn, taskOrChildOf } from './task-places.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';
import { enqueueIndexing, resolveIndexingQueue, type IndexingQueue, type IndexingSource } from '../../../shared/persistence/index.ts';
import { microseconds } from '../../../shared/persistence/index.ts';

const ArchiveRow = z.object({
  id: TaskId,
  ref: TaskRef,
  listId: ListId,
  parentTaskId: TaskId.nullable(),
  revision: z.int().min(1),
  archivedAt: z.date().nullable(),
  archivedStamp: z.string().nullable(),
  deleted: z.boolean(),
});
type ArchiveRow = z.infer<typeof ArchiveRow>;

async function readRows(tx: Transaction, workspaceId: WorkspaceId, condition: SQL, lock: boolean): Promise<ArchiveRow[]> {
  const query = tx
    .select({
      id: items.id,
      ref: items.ref,
      listId: tasks.listId,
      parentTaskId: tasks.parentTaskId,
      revision: items.revision,
      archivedAt: items.archivedAt,
      archivedStamp: microseconds(items.archivedAt),
      deleted: sql<boolean>`${items.deletedAt} is not null`,
    })
    .from(tasks)
    .innerJoin(items, and(eq(items.workspaceId, tasks.workspaceId), eq(items.id, tasks.itemId)))
    .where(and(eq(tasks.workspaceId, workspaceId), condition))
    .orderBy(asc(items.id));
  const rows = lock ? await query.for('no key update') : await query;
  return rows.map((row) => ArchiveRow.parse(row));
}

async function lockTasks(
  tx: Transaction,
  workspaceId: WorkspaceId,
  requestedIds: readonly string[],
  childrenOf: (located: readonly ArchiveRow[]) => string[],
  extraIds: (located: readonly ArchiveRow[]) => string[],
): Promise<ArchiveRow[]> {
  await lockWorkspaceStructure(tx, workspaceId);
  const located = (await readRows(tx, workspaceId, taskIdIn(requestedIds), false)).filter((row) => !row.deleted);
  if (located.length !== requestedIds.length) throw new DomainFailure(notFound('task'));
  await lockListsInOrder(tx, workspaceId, located.map((row) => row.listId));
  return readRows(tx, workspaceId, taskOrChildOf([...requestedIds, ...extraIds(located)], childrenOf(located)), true);
}

const ArchivedRow = z.object({ id: TaskId, revision: z.int().min(2), archivedAt: z.date() });
const RestoredRow = z.object({ id: TaskId, revision: z.int().min(2) });

export async function archiveTasksInTransaction(
  tx: Transaction,
  ctx: ExecutionContext,
  request: NormalizedArchiveTasks,
  indexOf: (taskId: string) => number,
  traceId: string | null,
  sessionId: string | null,
): Promise<ArchiveTasksResponse> {
  const requestedIds = request.tasks.map((item) => item.taskId);
  const requestedSet = new Set<string>(requestedIds);
  const locked = await lockTasks(
    tx,
    ctx.workspaceId,
    requestedIds,
    (located) => located.filter((row) => row.parentTaskId === null || !requestedSet.has(row.parentTaskId)).map((row) => row.id),
    () => [],
  );
  const rows: ArchivingRow[] = locked.map((row) => ({
    id: row.id,
    ref: row.ref,
    parentTaskId: row.parentTaskId,
    revision: row.revision,
    archived: row.archivedStamp !== null,
    deleted: row.deleted,
  }));
  const plan = planArchiveTasks({ request, rows, indexOf });
  const bumped = await tx
    .update(items)
    .set({ archivedAt: sql`now()`, revision: sql`${items.revision} + 1`, updatedAt: sql`now()` })
    .where(and(eq(items.workspaceId, ctx.workspaceId), inArray(items.id, plan.tasks.map((task) => task.id))))
    .returning({ id: items.id, revision: items.revision, archivedAt: items.archivedAt });
  const after = new Map(bumped.map((row) => ArchivedRow.parse(row)).map((row) => [row.id, row]));
  const archived = plan.tasks.map((task) => {
    const done = ArchivedRow.parse(after.get(task.id));
    return { task, revision: done.revision, archivedAt: done.archivedAt.toISOString() };
  });
  await tx.insert(activity).values(
    archived.map(({ task, revision, archivedAt }) => ({
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      operation: ARCHIVE_TASK_OPERATION,
      itemId: task.id,
      before: { archivedAt: null },
      after: { archivedAt },
      revision,
      traceId,
      sessionId,
    })),
  );
  return ArchiveTasksResponse.parse({
    archived: archived.map(({ task, revision }) => ({ id: task.id, ref: task.ref, parentTaskId: task.parentTaskId, revision })),
  });
}

export function archiveTasksOutcome(db: Database, context: ExecutionContextInput, input: ArchiveTasksInput, idempotencyKey: string): Promise<ArchiveTasksResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.taskArchive,
      operation: ARCHIVE_TASK_OPERATION,
      normalize: () => normalizeArchiveTasksInput(input),
      responseSchema: ArchiveTasksResponse,
      run: (tx, ctx, request, traceId) => archiveTasksInTransaction(tx, ctx, request, requestIndexOf(input.tasks.map((item) => item.taskId)), traceId, null),
    },
    FEATURES.tasks,
  );
}

export async function restoreTasksInTransaction(
  tx: Transaction,
  ctx: ExecutionContext,
  request: NormalizedRestoreTasks,
  indexOf: (taskId: string) => number,
  traceId: string | null,
  indexing: IndexingQueue | null = null,
): Promise<RestoreTasksResponse> {
  const locked = await lockTasks(
    tx,
    ctx.workspaceId,
    request.taskIds,
    () => [...request.taskIds],
    (located) => located.flatMap((row) => (row.parentTaskId === null ? [] : [row.parentTaskId])),
  );
  const rows: RestoringRow[] = locked.map((row) => ({
    id: row.id,
    ref: row.ref,
    parentTaskId: row.parentTaskId,
    revision: row.revision,
    archivedStamp: row.archivedStamp,
    deleted: row.deleted,
  }));
  const plan = planRestoreTasks({ request, rows, indexOf });
  const former = new Map(locked.map((row) => [row.id, row.archivedAt]));
  const bumped = await tx
    .update(items)
    .set({ archivedAt: null, revision: sql`${items.revision} + 1`, updatedAt: sql`now()` })
    .where(and(eq(items.workspaceId, ctx.workspaceId), inArray(items.id, plan.tasks.map((task) => task.id))))
    .returning({ id: items.id, revision: items.revision });
  const after = new Map(bumped.map((row) => RestoredRow.parse(row)).map((row) => [row.id, row.revision]));
  const restored = plan.tasks.map((task) => ({
    task,
    revision: RestoredRow.shape.revision.parse(after.get(task.id)),
    archivedAt: z.date().parse(former.get(task.id)).toISOString(),
  }));
  await tx.insert(activity).values(
    restored.map(({ task, revision, archivedAt }) => ({
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      operation: RESTORE_TASK_OPERATION,
      itemId: task.id,
      before: { archivedAt },
      after: { archivedAt: null },
      revision,
      traceId,
      sessionId: null,
    })),
  );
  await enqueueIndexing(tx, indexing, ctx.workspaceId, plan.tasks.map((task) => task.id));
  return RestoreTasksResponse.parse({
    restored: restored.map(({ task, revision }) => ({ id: task.id, ref: task.ref, parentTaskId: task.parentTaskId, revision })),
  });
}

export async function restoreTasksOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: RestoreTasksInput,
  idempotencyKey: string,
  indexingSource: IndexingSource | null = null,
): Promise<RestoreTasksResult> {
  const indexing = await resolveIndexingQueue(indexingSource);
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.taskRestore,
      operation: RESTORE_TASK_OPERATION,
      normalize: () => normalizeRestoreTasksInput(input),
      responseSchema: RestoreTasksResponse,
      run: (tx, ctx, request, traceId) => restoreTasksInTransaction(tx, ctx, request, requestIndexOf(input.taskIds), traceId, indexing),
    },
    FEATURES.tasks,
  );
}
