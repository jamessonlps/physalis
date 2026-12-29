import {
  MoveTasksResponse,
  notFound,
  StatusGroup,
  StatusId,
  type ExecutionContext,
  type ExecutionContextInput,
  type ListId,
  type MoveTasksInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, statuses, type Database } from '@physalis/db';
import { SPAN_NAMES } from '@physalis/telemetry';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { MoveTasksResult } from '../domain/results.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { MOVE_TASKS_OPERATION, normalizeMoveTasksInput, planMoveTasks, type DestinationStatus, type MovingRow, type NormalizedMoveTasks } from '../domain/move-tasks.ts';
import { positionAfter } from '../../../shared/domain/index.ts';
import { assertListExists } from '../../hierarchy/index.ts';
import { executeIdempotentWrite } from '../../../shared/persistence/index.ts';
import { positionAtEnd } from './siblings.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import { lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import { applyPlaces, lockListsInOrder, placedTasks, placeOf, taskIdIn, taskOrChildOf, type PlacedRow } from './task-places.ts';
import { refreshReminderTimes } from '../../reminders/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';
import { resolveIndexingQueue, type IndexingQueue, type IndexingSource } from '../../../shared/persistence/index.ts';

const StatusRow = z.object({ id: StatusId, group: StatusGroup, isDefault: z.boolean() });

export async function listStatuses(tx: Transaction, workspaceId: WorkspaceId, listId: ListId): Promise<DestinationStatus[]> {
  const rows = await tx
    .select({ id: statuses.id, group: statuses.group, isDefault: statuses.isDefault })
    .from(statuses)
    .where(and(eq(statuses.workspaceId, workspaceId), eq(statuses.listId, listId)));
  return rows.map((row) => StatusRow.parse(row));
}

export async function withGroups(tx: Transaction, workspaceId: WorkspaceId, rows: readonly PlacedRow[]): Promise<MovingRow[]> {
  const found = await tx
    .select({ id: statuses.id, group: statuses.group })
    .from(statuses)
    .where(and(eq(statuses.workspaceId, workspaceId), inArray(statuses.id, rows.map((row) => row.statusId))));
  const groups = new Map(found.map((status) => [status.id, StatusGroup.parse(status.group)]));
  return rows.map((row) => ({ ...row, statusGroup: StatusGroup.parse(groups.get(row.statusId)) }));
}

export async function moveTasksInTransaction(
  tx: Transaction,
  ctx: ExecutionContext,
  request: NormalizedMoveTasks,
  traceId: string | null,
  indexing: IndexingQueue | null,
  sessionId: string | null,
): Promise<MoveTasksResponse> {
  await lockWorkspaceStructure(tx, ctx.workspaceId);
  await assertListExists(tx, ctx.workspaceId, request.toListId);
  const requestedIds = request.tasks.map((item) => item.taskId);
  const located = (await placedTasks(tx, ctx.workspaceId, taskIdIn(requestedIds), false)).filter((row) => !row.deleted);
  if (located.length !== requestedIds.length) throw new DomainFailure(notFound('task'));
  await lockListsInOrder(tx, ctx.workspaceId, [request.toListId, ...located.map((row) => row.listId)]);
  const requestedSet = new Set<string>(requestedIds);
  const rootIds = located.filter((row) => row.parentTaskId === null || !requestedSet.has(row.parentTaskId)).map((row) => row.id);
  const locked = await placedTasks(tx, ctx.workspaceId, taskOrChildOf(requestedIds, rootIds), true);

  const plan = planMoveTasks({
    request,
    rows: await withGroups(tx, ctx.workspaceId, locked),
    lockedListOf: new Map(located.map((row) => [row.id, row.listId])),
    destination: await listStatuses(tx, ctx.workspaceId, request.toListId),
  });
  let last: string | null = null;
  const nextRootPosition = async (): Promise<string> => {
    last = last === null ? await positionAtEnd(tx, { workspaceId: ctx.workspaceId, listId: request.toListId, parentTaskId: null }) : positionAfter(last);
    return last;
  };
  const writes = [];
  for (const entry of plan.tasks) {
    const to = {
      id: entry.task.id,
      listId: request.toListId,
      statusId: entry.statusId,
      parentTaskId: entry.parentTaskId,
      position: entry.isRoot ? await nextRootPosition() : entry.task.position,
    };
    writes.push({ entry, to });
  }
  const revisions = await applyPlaces(tx, ctx.workspaceId, writes.map((write) => write.to), indexing);
  const moved = [];
  for (const { entry, to } of writes) {
    const revision = revisions.get(entry.task.id);
    await tx.insert(activity).values({
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      operation: MOVE_TASKS_OPERATION,
      itemId: entry.task.id,
      before: placeOf(entry.task),
      after: { ...placeOf(to), rootTaskId: entry.rootTaskId },
      revision,
      traceId,
      sessionId,
    });
    if (entry.visible) moved.push({ id: to.id, ref: entry.task.ref, statusId: to.statusId, parentTaskId: to.parentTaskId, revision });
  }
  await refreshReminderTimes(
    tx,
    ctx.workspaceId,
    writes.map((write) => write.to.id),
  );
  return MoveTasksResponse.parse({ toListId: request.toListId, moved });
}

export async function moveTasksOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: MoveTasksInput,
  idempotencyKey: string,
  indexingSource: IndexingSource | null = null,
): Promise<MoveTasksResult> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'person',
    span: SPAN_NAMES.taskMove,
    feature: FEATURES.tasks,
    operation: MOVE_TASKS_OPERATION,
    normalize: () => normalizeMoveTasksInput(input),
    hash: (request) => request,
    storedSchema: MoveTasksResponse,
    prepare: () => resolveIndexingQueue(indexingSource),
    run: async ({ tx, ctx, request, traceId, prepared: indexing }) => {
      const response = await moveTasksInTransaction(tx, ctx, request, traceId, indexing, null);
      return { stored: response, fresh: response };
    },
  });
}
