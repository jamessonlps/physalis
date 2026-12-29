import {
  conflict,
  notFound,
  TaskRef,
  UpdateTaskResponse,
  validation,
  type ExecutionContext,
  type ExecutionContextInput,
  TaskOutput,
  type UpdateTaskInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, items, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES } from '@physalis/telemetry';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { UpdateTaskAndReadResult, UpdateTaskResult } from '../domain/results.ts';
import { DomainFailure, SCOPE_OF_WRITE } from '../../../shared/domain/index.ts';
import {
  diffTaskChanges,
  mergedDateIssues,
  normalizeUpdateTaskInput,
  UPDATE_TASK_OPERATION,
  type NormalizedUpdateTask,
  type TaskFieldChanges,
} from '../domain/update-task.ts';
import { assertActorExists } from '../../../shared/persistence/index.ts';
import { assertStatusInList, locateList } from '../../hierarchy/index.ts';
import { assertTaskLocatorsInScope, executeIdempotentWrite, rootOnly } from '../../../shared/persistence/index.ts';
import type { PersonOrAgentModeWrite } from '../../../shared/persistence/index.ts';
import { searchVector } from '../../../shared/persistence/index.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import { findTask, taskLocatorCondition } from '../../../shared/persistence/index.ts';
import { entersClosedGroup, lockForOccurrence, spawnOccurrence } from './recurrence-spawn.ts';
import { refreshReminderTimes } from '../../reminders/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';
import { enqueueIndexing, resolveIndexingQueue, type IndexingQueue, type IndexingSource } from '../../../shared/persistence/index.ts';
import { getTask } from './read-task.ts';

const StoredUpdateTaskResponse = UpdateTaskResponse.extend({ spawnedRef: TaskRef.nullable().default(null) });

const UpdatedItem = z.object({ revision: z.int().min(2) });
const InsertedActivity = z.object({ id: z.uuid() });

export async function lockTask(tx: Transaction, workspaceId: WorkspaceId, locator: string): Promise<TaskOutput> {
  const task = await findTask(tx, workspaceId, taskLocatorCondition(locator), 'no key update');
  if (task === undefined) throw new DomainFailure(notFound('task'));
  if (task.archivedAt !== null) throw new DomainFailure(validation([{ path: ['taskId'], code: 'task_archived' }]));
  return task;
}

async function assertChangesAccepted(tx: Transaction, current: TaskOutput, changes: Readonly<TaskFieldChanges>): Promise<void> {
  if (changes.statusId !== undefined && changes.statusId !== current.statusId) {
    await assertStatusInList(tx, current.workspaceId, current.listId, changes.statusId, ['changes', 'statusId']);
  }
  const dateIssues = mergedDateIssues(current, changes);
  if (dateIssues.length > 0) throw new DomainFailure(validation(dateIssues));
  if (changes.assigneeActorId !== undefined && changes.assigneeActorId !== null) {
    await assertActorExists(tx, current.workspaceId, changes.assigneeActorId);
  }
}

export async function applyChanges(tx: Transaction, current: TaskOutput, after: TaskFieldChanges): Promise<number> {
  const [item] = await tx
    .update(items)
    .set({ title: after.title, revision: sql`${items.revision} + 1`, updatedAt: sql`now()` })
    .where(and(eq(items.workspaceId, current.workspaceId), eq(items.id, current.id)))
    .returning({ revision: items.revision });
  const searchChanged = after.title !== undefined || after.descriptionMd !== undefined;
  await tx
    .update(tasks)
    .set({
      descriptionMd: after.descriptionMd,
      statusId: after.statusId,
      priority: after.priority,
      taskType: after.taskType,
      startDate: after.startDate,
      dueDate: after.dueDate,
      assigneeActorId: after.assigneeActorId,
      estimateMinutes: after.estimateMinutes,
      tsv: searchChanged
        ? searchVector(after.title ?? current.title, after.descriptionMd ?? current.descriptionMd)
        : undefined,
    })
    .where(and(eq(tasks.workspaceId, current.workspaceId), eq(tasks.itemId, current.id)));
  return UpdatedItem.parse(item).revision;
}

export interface TaskUpdateGate {
  readonly lock: () => Promise<void>;
  readonly authorize: (current: TaskOutput) => Promise<string | null>;
}

export interface TaskUpdateApplied {
  readonly response: UpdateTaskResponse;
  readonly current: TaskOutput;
  readonly before: TaskFieldChanges;
  readonly after: TaskFieldChanges;
  readonly activityId: string | null;
}

export interface TaskUpdateOptions {
  readonly traceId: string | null;
  readonly now: Date;
  readonly indexing: Awaited<ReturnType<typeof resolveIndexingQueue>>;
  readonly compensatedActivityId?: string | null;
  readonly expect?: (current: TaskOutput) => void;
}

export async function applyTaskUpdate(
  tx: Transaction,
  ctx: ExecutionContext,
  update: NormalizedUpdateTask,
  gate: TaskUpdateGate,
  options: TaskUpdateOptions,
): Promise<TaskUpdateApplied> {
  const { traceId, now, indexing } = options;
  await gate.lock();
  const mayRecur = update.changes.statusId !== undefined && (await lockForOccurrence(tx, ctx.workspaceId, update.taskId));
  const current = await lockTask(tx, ctx.workspaceId, update.taskId);
  if (options.expect !== undefined) options.expect(current);
  else if (current.revision !== update.expectedRevision) throw new DomainFailure(conflict('revision'));
  const sessionId = await gate.authorize(current);
  await assertChangesAccepted(tx, current, update.changes);

  const { before, after } = diffTaskChanges(current, update.changes);
  let revision = current.revision;
  let activityId: string | null = null;
  if (Object.keys(after).length > 0) {
    revision = await applyChanges(tx, current, after);
    const [row] = await tx
      .insert(activity)
      .values({
        workspaceId: ctx.workspaceId,
        actorId: ctx.actorId,
        operation: UPDATE_TASK_OPERATION,
        itemId: current.id,
        before,
        after,
        revision,
        traceId,
        sessionId,
        compensatedActivityId: options.compensatedActivityId ?? null,
      })
      .returning({ id: activity.id });
    activityId = InsertedActivity.parse(row).id;
    if (after.dueDate !== undefined || after.statusId !== undefined) await refreshReminderTimes(tx, ctx.workspaceId, [current.id]);
  }
  const spawned =
    mayRecur && after.statusId !== undefined && (await entersClosedGroup(tx, ctx.workspaceId, current.statusId, after.statusId))
      ? await spawnOccurrence(tx, { ctx, task: { ...current, ...after }, traceId, sessionId, now })
      : null;
  const response = UpdateTaskResponse.parse({ id: current.id, ref: current.ref, revision, spawnedRef: spawned === null ? null : spawned.ref });
  await enqueueIndexing(tx, indexing, ctx.workspaceId, [current.id, spawned?.id].filter((id): id is string => id !== undefined));
  return { response, current, before, after, activityId };
}

export async function updateTask(
  db: Database,
  context: ExecutionContextInput,
  input: UpdateTaskInput,
  idempotencyKey: string,
  now?: Date,
): Promise<UpdateTaskResponse> {
  return (await updateTaskOutcome(db, context, input, idempotencyKey, now)).response;
}

export async function updateTaskOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: UpdateTaskInput,
  idempotencyKey: string,
  now: Date = new Date(),
  indexingSource: IndexingSource | null = null,
): Promise<UpdateTaskResult> {
  return executeIdempotentWrite(db, context, idempotencyKey, updateTaskWrite(input, now, indexingSource, (_tx, _ctx, response) => Promise.resolve(response)));
}

export async function updateTaskAndRead(
  db: Database,
  context: ExecutionContextInput,
  input: UpdateTaskInput,
  idempotencyKey: string,
  now: Date = new Date(),
  indexingSource: IndexingSource | null = null,
): Promise<UpdateTaskAndReadResult> {
  const outcome = await executeIdempotentWrite(
    db,
    context,
    idempotencyKey,
    updateTaskWrite(input, now, indexingSource, async (tx, ctx, response) => ({
      task: TaskOutput.parse(await findTask(tx, ctx.workspaceId, eq(items.id, response.id))),
      spawnedRef: response.spawnedRef,
    })),
  );
  if (!outcome.replayed) return { ...outcome.response, replayed: false };
  return { task: await getTask(db, context, outcome.response.id), spawnedRef: outcome.response.spawnedRef, replayed: true };
}

function updateTaskWrite<Fresh>(
  input: UpdateTaskInput,
  now: Date,
  indexingSource: IndexingSource | null,
  fresh: (tx: Transaction, ctx: ExecutionContext, response: UpdateTaskResponse) => Promise<Fresh>,
): PersonOrAgentModeWrite<NormalizedUpdateTask, UpdateTaskResponse, Fresh, IndexingQueue | null> {
  return {
    access: 'person-or-agent',
    scopes: SCOPE_OF_WRITE.update_task,
    now,
    tokenTargets: (tx, ctx, update, scope) => assertTaskLocatorsInScope(tx, ctx.workspaceId, rootOnly(scope), [update.taskId]),
    span: SPAN_NAMES.taskUpdate,
    feature: FEATURES.tasks,
    operation: UPDATE_TASK_OPERATION,
    normalize: () => normalizeUpdateTaskInput(input),
    hash: (update) => update,
    storedSchema: StoredUpdateTaskResponse,
    prepare: () => resolveIndexingQueue(indexingSource),
    run: async ({ tx, ctx, request: update, traceId, gate, prepared: indexing }) => {
      const { response } = await applyTaskUpdate(
        tx,
        ctx,
        update,
        {
          lock: () => Promise.resolve(),
          authorize: async (current) => (await gate.authorize()).charge(() => locateList(tx, ctx.workspaceId, current.listId)),
        },
        { traceId, now, indexing },
      );
      return { stored: response, fresh: await fresh(tx, ctx, response) };
    },
  };
}
