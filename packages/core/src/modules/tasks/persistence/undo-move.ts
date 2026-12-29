import {
  notFound,
  TaskId,
  UndoMoveTasksResponse,
  type ExecutionContextInput,
  type UndoMoveTasksInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, type Database } from '@physalis/db';
import { SPAN_NAMES } from '@physalis/telemetry';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { UndoMoveTasksResult } from '../domain/results.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { MOVE_TASKS_OPERATION } from '../domain/move-tasks.ts';
import { MoveAfter, MovePlace, normalizeUndoMoveInput, planUndoMove, UNDO_MOVE_TASKS_OPERATION, type MoveRecord } from '../domain/undo-move.ts';
import { formerStatuses } from '../../hierarchy/index.ts';
import { executeIdempotentWrite } from '../../../shared/persistence/index.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import { lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import { applyPlaces, lockListsInOrder, placedTasks, placeOf, taskIdIn, taskOrChildOf, type PlacedRow } from './task-places.ts';
import { refreshReminderTimes } from '../../reminders/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';
import { resolveIndexingQueue, type IndexingSource } from '../../../shared/persistence/index.ts';

const RecordRow = z.object({ itemId: TaskId, revision: z.int().min(1), before: MovePlace, after: MoveAfter });

async function moveRecords(tx: Transaction, workspaceId: WorkspaceId, taskIds: readonly string[]) {
  const rows = await tx
    .select({ itemId: activity.itemId, revision: activity.revision, before: activity.before, after: activity.after })
    .from(activity)
    .where(and(eq(activity.workspaceId, workspaceId), eq(activity.operation, MOVE_TASKS_OPERATION), inArray(activity.itemId, [...taskIds])));
  const records = new Map<string, MoveRecord>(rows.map((row) => RecordRow.parse(row)).map((record) => [`${record.itemId}@${String(record.revision)}`, record]));
  return (itemId: string, revision: number): MoveRecord | undefined => records.get(`${itemId}@${String(revision)}`);
}

function rootsOf(record: (itemId: string, revision: number) => MoveRecord | undefined, moves: readonly { taskId: string; revision: number }[]): TaskId[] {
  return [...new Set(moves.flatMap((item) => record(item.taskId, item.revision)?.after.rootTaskId ?? []))];
}

export async function undoMoveTasksOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: UndoMoveTasksInput,
  idempotencyKey: string,
  indexingSource: IndexingSource | null = null,
): Promise<UndoMoveTasksResult> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'person',
    span: SPAN_NAMES.taskMoveUndo,
    feature: FEATURES.tasks,
    operation: UNDO_MOVE_TASKS_OPERATION,
    normalize: () => normalizeUndoMoveInput(input),
    hash: (request) => request,
    storedSchema: UndoMoveTasksResponse,
    prepare: () => resolveIndexingQueue(indexingSource),
    run: async ({ tx, ctx, request, traceId, prepared: indexing }) => {
      await lockWorkspaceStructure(tx, ctx.workspaceId);
      const requestedIds = request.moves.map((item) => item.taskId);
      const requested = (await placedTasks(tx, ctx.workspaceId, taskIdIn(requestedIds), false)).filter((row) => !row.deleted);
      if (requested.length !== requestedIds.length) throw new DomainFailure(notFound('task'));

      const seen = await moveRecords(tx, ctx.workspaceId, requestedIds);
      const roots = rootsOf(seen, request.moves);
      const members = await placedTasks(tx, ctx.workspaceId, taskOrChildOf(roots, roots), false);
      const memberRecords = await moveRecords(tx, ctx.workspaceId, members.map((row) => row.id));
      const formerParents = members.flatMap((row) => memberRecords(row.id, row.revision)?.before.parentTaskId ?? []);
      const before = request.moves.flatMap((item) => seen(item.taskId, item.revision)?.before.listId ?? []);
      await lockListsInOrder(tx, ctx.workspaceId, [...members.map((row) => row.listId), ...before]);
      const restorable = await formerStatuses(
        tx,
        ctx.workspaceId,
        and(eq(activity.operation, MOVE_TASKS_OPERATION), inArray(activity.itemId, [...requestedIds, ...members.map((row) => row.id)])),
        true,
      );
      const locked = await placedTasks(tx, ctx.workspaceId, taskIdIn([...requestedIds, ...members.map((row) => row.id), ...formerParents]), true);

      const rows = new Map<string, PlacedRow>(locked.map((row) => [row.id, row]));
      const byTask = new Map<string, (typeof request.moves)[number]>(request.moves.map((item) => [item.taskId, item]));
      const record = await moveRecords(tx, ctx.workspaceId, locked.map((row) => row.id));
      const plan = planUndoMove({
        items: locked.flatMap((task) => {
          const item = byTask.get(task.id);
          return item === undefined ? [] : [{ item, task }];
        }),
        record,
        unit: (rootId) => ({ root: rows.get(rootId), children: locked.filter((row) => row.parentTaskId === rootId) }),
        formerParent: (parentId) => rows.get(parentId),
        statusExists: (statusId) => restorable.has(statusId),
      });
      if (plan.restores.length > 0) {
        const revisions = await applyPlaces(
          tx,
          ctx.workspaceId,
          plan.restores.map((restore) => ({ id: restore.task.id, ...restore.to })),
          indexing,
        );
        for (const restore of plan.restores) {
          await tx.insert(activity).values({
            workspaceId: ctx.workspaceId,
            actorId: ctx.actorId,
            operation: UNDO_MOVE_TASKS_OPERATION,
            itemId: restore.task.id,
            before: placeOf(restore.task),
            after: placeOf(restore.to),
            revision: revisions.get(restore.task.id),
            traceId,
            sessionId: null,
          });
        }
        await refreshReminderTimes(
          tx,
          ctx.workspaceId,
          plan.restores.map((restore) => restore.task.id),
        );
      }
      const response = UndoMoveTasksResponse.parse({
        items: plan.items.map((item) => ({ id: item.task.id, ref: item.task.ref, effect: item.effect, reason: item.reason })),
      });
      return { stored: response, fresh: response };
    },
  });
}
