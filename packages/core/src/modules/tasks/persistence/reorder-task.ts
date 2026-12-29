import {
  conflict,
  notFound,
  ReorderTaskResponse,
  TaskRef,
  type ExecutionContextInput,
  type ReorderTaskInput,
  type StatusId,
  type TaskId,
  type TaskOutput,
} from '@physalis/contracts';
import { activity, items, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES } from '@physalis/telemetry';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ReorderTaskResult } from '../domain/results.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { keyBetween, positionBetween } from '../../../shared/domain/index.ts';
import {
  normalizeReorderTaskInput,
  planMove,
  REORDER_TASK_OPERATION,
  type ColumnTask,
  type NeighborRequest,
} from '../domain/reorder-task.ts';
import { assertStatusInList } from '../../hierarchy/index.ts';
import { executeIdempotentWrite } from '../../../shared/persistence/index.ts';
import { rebalanceSiblings, siblingsOf } from './siblings.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import { entersClosedGroup, spawnOccurrence } from './recurrence-spawn.ts';
import { lockListPositions, lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import { readRecurrenceState } from './task-recurrence.ts';
import { findTask } from '../../../shared/persistence/index.ts';
import { refreshReminderTimes } from '../../reminders/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';
import { enqueueIndexing, resolveIndexingQueue, type IndexingSource } from '../../../shared/persistence/index.ts';

const StoredReorderTaskResponse = ReorderTaskResponse.extend({ spawnedRef: TaskRef.nullable().default(null) });

const MovedItem = z.object({ revision: z.int().min(2) });

function reorderable(task: TaskOutput | undefined): TaskOutput {
  if (task === undefined || task.archivedAt !== null) throw new DomainFailure(notFound('task'));
  return task;
}

async function readColumn(tx: Transaction, task: TaskOutput, statusId: StatusId): Promise<ColumnTask[]> {
  return tx
    .select({ id: items.id, position: tasks.position })
    .from(tasks)
    .innerJoin(items, and(eq(items.workspaceId, tasks.workspaceId), eq(items.id, tasks.itemId)))
    .where(and(siblingsOf(task), eq(tasks.statusId, statusId), isNull(items.deletedAt), isNull(items.archivedAt)))
    .orderBy(asc(tasks.position), asc(items.id));
}

async function lockNeighbors(tx: Transaction, task: TaskOutput, request: NeighborRequest): Promise<void> {
  const ids = [request.beforeTaskId, request.afterTaskId].filter((id): id is TaskId => id !== null);
  if (ids.length === 0) return;
  await tx
    .select({ id: items.id })
    .from(tasks)
    .innerJoin(items, and(eq(items.workspaceId, tasks.workspaceId), eq(items.id, tasks.itemId)))
    .where(and(siblingsOf(task), inArray(items.id, ids)))
    .orderBy(asc(items.id))
    .for('no key update');
}

async function rebalancedPosition(tx: Transaction, task: TaskOutput, statusId: StatusId, request: NeighborRequest): Promise<string> {
  await rebalanceSiblings(tx, task);
  const move = planMove(await readColumn(tx, task, statusId), task.id, request);
  return positionBetween(move.lower, move.upper);
}

async function applyMove(tx: Transaction, task: TaskOutput, statusId: StatusId, position: string): Promise<number> {
  const [item] = await tx
    .update(items)
    .set({ revision: sql`${items.revision} + 1`, updatedAt: sql`now()` })
    .where(and(eq(items.workspaceId, task.workspaceId), eq(items.id, task.id)))
    .returning({ revision: items.revision });
  await tx
    .update(tasks)
    .set({ statusId, position })
    .where(and(eq(tasks.workspaceId, task.workspaceId), eq(tasks.itemId, task.id)));
  return MovedItem.parse(item).revision;
}

export async function reorderTask(
  db: Database,
  context: ExecutionContextInput,
  input: ReorderTaskInput,
  idempotencyKey: string,
): Promise<ReorderTaskResponse> {
  return (await reorderTaskOutcome(db, context, input, idempotencyKey)).response;
}

export async function reorderTaskOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: ReorderTaskInput,
  idempotencyKey: string,
  now: Date = new Date(),
  indexingSource: IndexingSource | null = null,
): Promise<ReorderTaskResult> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'person',
    span: SPAN_NAMES.taskReorder,
    feature: FEATURES.tasks,
    operation: REORDER_TASK_OPERATION,
    normalize: () => normalizeReorderTaskInput(input),
    hash: (request) => request,
    storedSchema: StoredReorderTaskResponse,
    prepare: () => resolveIndexingQueue(indexingSource),
    run: async ({ tx, ctx, request, traceId, prepared: indexing }) => {
      const located = reorderable(await findTask(tx, ctx.workspaceId, eq(items.id, request.taskId)));
      const mayRecur = request.statusId !== null && (await readRecurrenceState(tx, ctx.workspaceId, located.id)).stored !== null;
      if (mayRecur) await lockWorkspaceStructure(tx, ctx.workspaceId);
      await lockListPositions(tx, ctx.workspaceId, located.listId);
      const locked = await findTask(tx, ctx.workspaceId, sql`${items.id} = ${located.id} and ${tasks.listId} = ${located.listId}`, 'no key update');
      if (locked === undefined) throw new DomainFailure(conflict('revision'));
      const current = reorderable(locked);
      if (current.revision !== request.expectedRevision) throw new DomainFailure(conflict('revision'));
      if (request.statusId !== null) {
        await assertStatusInList(tx, ctx.workspaceId, current.listId, request.statusId, ['statusId']);
      }
      const statusId = request.statusId ?? current.statusId;

      await lockNeighbors(tx, current, request);
      const move = planMove(await readColumn(tx, current, statusId), current.id, request);
      let revision = current.revision;
      if (!move.unchanged) {
        const position = keyBetween(move.lower, move.upper) ?? (await rebalancedPosition(tx, current, statusId, request));
        revision = await applyMove(tx, current, statusId, position);
        await tx.insert(activity).values({
          workspaceId: ctx.workspaceId,
          actorId: ctx.actorId,
          operation: REORDER_TASK_OPERATION,
          itemId: current.id,
          before: { statusId: current.statusId },
          after: { statusId, beforeTaskId: request.beforeTaskId, afterTaskId: request.afterTaskId },
          revision,
          traceId,
          sessionId: null,
        });
        if (statusId !== current.statusId) await refreshReminderTimes(tx, ctx.workspaceId, [current.id]);
      }
      const spawned =
        mayRecur && statusId !== current.statusId && (await entersClosedGroup(tx, ctx.workspaceId, current.statusId, statusId))
          ? await spawnOccurrence(tx, { ctx, task: { ...current, statusId }, traceId, sessionId: null, now })
          : null;
      const response = ReorderTaskResponse.parse({ id: current.id, ref: current.ref, statusId, revision, spawnedRef: spawned === null ? null : spawned.ref });
      await enqueueIndexing(tx, indexing, ctx.workspaceId, [current.id, spawned?.id].filter((id): id is string => id !== undefined));
      return { stored: response, fresh: response };
    },
  });
}
