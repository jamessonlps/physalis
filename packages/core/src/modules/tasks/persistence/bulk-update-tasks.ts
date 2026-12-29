import {
  BulkUpdateTasksResponse,
  ListId,
  notFound,
  StatusGroup,
  TagId,
  TASKS_IN_DIFFERENT_LISTS,
  validation,
  FieldId,
  type BulkChangedTask,
  type BulkSkippedTask,
  type BulkSkipReason,
  type FieldValue,
  type BulkUpdateTasksInput,
  type ExecutionContext,
  type ExecutionContextInput,
  TaskId,
  type TaskOutput,
  type ValidationIssue,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, items, statuses, tags, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES } from '@physalis/telemetry';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  BULK_UPDATE_TASKS_OPERATION,
  bulkActivityPayload,
  bulkHashValue,
  bulkIndexTargets,
  bulkSkipError,
  normalizeBulkUpdateInput,
  planBulkTask,
  type BulkFieldWrite,
  type BulkIndexOutcome,
  type BulkTaskState,
  type NormalizedBulkUpdate,
} from '../domain/bulk-update.ts';
import type { BulkUpdateTasksResult } from '../domain/results.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import type { TaskFieldChanges } from '../domain/update-task.ts';
import { assertActorExists } from '../../../shared/persistence/index.ts';
import { assertStatusInList } from '../../hierarchy/index.ts';
import { executeIdempotentWrite } from '../../../shared/persistence/index.ts';
import { enqueueIndexing, resolveIndexingQueue, type IndexingQueue, type IndexingSource } from '../../../shared/persistence/index.ts';
import { entersClosedGroup, spawnOccurrence } from './recurrence-spawn.ts';
import { refreshReminderTimes } from '../../reminders/index.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import { lockListPositions, lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import { fieldValuesOf, tagIdsOf } from './task-facets.ts';
import { applyTaskFields, resolveFieldWrites, writtenValue } from '../../task-content/index.ts';
import { ITEM_COLUMNS, TASK_COLUMNS, toTaskOutput } from '../../../shared/persistence/index.ts';
import { applyTaskTags } from '../../task-content/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

export interface BulkUpdateOptions {
  readonly mode: 'partial' | 'strict';
  readonly traceId: string | null;
  readonly sessionId: string | null;
  readonly now: Date;
  readonly indexing: IndexingQueue | null;
}

const SeenRow = z.object({ id: z.uuid(), listId: ListId, recurring: z.boolean() });
const RevisionRow = z.object({ revision: z.int().min(2) });

export async function readRequested(tx: Transaction, workspaceId: WorkspaceId, taskIds: readonly string[]) {
  const rows = await tx
    .select({ id: items.id, listId: tasks.listId, recurring: sql<boolean>`${tasks.recurrence} is not null` })
    .from(items)
    .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .where(and(eq(items.workspaceId, workspaceId), isNull(items.deletedAt), inArray(items.id, [...taskIds])));
  return rows.map((row) => SeenRow.parse(row));
}

async function closesTasks(tx: Transaction, workspaceId: WorkspaceId, statusId: string | undefined): Promise<boolean> {
  if (statusId === undefined) return false;
  const [row] = await tx
    .select({ group: statuses.group })
    .from(statuses)
    .where(and(eq(statuses.workspaceId, workspaceId), eq(statuses.id, statusId)));
  return row !== undefined && StatusGroup.parse(row.group) === 'closed';
}

export async function lockTasks(tx: Transaction, workspaceId: WorkspaceId, taskIds: readonly string[]): Promise<Map<string, TaskOutput>> {
  const rows = await tx
    .select({ ...ITEM_COLUMNS, ...TASK_COLUMNS })
    .from(items)
    .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .where(and(eq(items.workspaceId, workspaceId), isNull(items.deletedAt), inArray(items.id, [...taskIds])))
    .orderBy(asc(items.id))
    .for('no key update');
  return new Map(rows.map((row) => toTaskOutput(row)).map((task) => [task.id, task]));
}

async function tagIssues(tx: Transaction, workspaceId: WorkspaceId, request: NormalizedBulkUpdate): Promise<ValidationIssue[]> {
  const { addTagIds, removeTagIds } = request.changes;
  if (addTagIds.length === 0 && removeTagIds.length === 0) return [];
  const found = new Set(
    (
      await tx
        .select({ id: tags.id })
        .from(tags)
        .where(and(eq(tags.workspaceId, workspaceId), inArray(tags.id, [...addTagIds, ...removeTagIds])))
        .orderBy(asc(tags.id))
        .for('key share')
    ).map((row) => TagId.parse(row.id)),
  );
  const missing = (list: 'addTagIds' | 'removeTagIds', ids: readonly TagId[]): ValidationIssue[] =>
    ids.flatMap((id, index) => (found.has(id) ? [] : [{ path: ['changes', list, index], code: 'unknown_tag' }]));
  return [...missing('addTagIds', addTagIds), ...missing('removeTagIds', removeTagIds)];
}

export async function assertRequestAccepted(tx: Transaction, workspaceId: WorkspaceId, listId: ListId, request: NormalizedBulkUpdate): Promise<BulkFieldWrite[]> {
  const { core, fields } = request.changes;
  if (core.statusId !== undefined) await assertStatusInList(tx, workspaceId, listId, core.statusId, ['changes', 'statusId']);
  if (core.assigneeActorId !== undefined && core.assigneeActorId !== null) await assertActorExists(tx, workspaceId, core.assigneeActorId);
  const issues = await tagIssues(tx, workspaceId, request);
  const resolved = await resolveFieldWrites(tx, workspaceId, listId, fields, (change) => ['changes', 'fields', change.index]);
  issues.push(...resolved.issues);
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return resolved.writes.map(({ fieldId, write }) => ({ fieldId, value: writtenValue(write) }));
}

export function stateOf(
  task: TaskOutput,
  listId: ListId,
  tagIds: ReadonlyMap<string, TagId[]>,
  values: ReadonlyMap<string, Record<string, FieldValue>>,
): BulkTaskState {
  return {
    id: task.id,
    ref: task.ref,
    revision: task.revision,
    archived: task.archivedAt !== null,
    inList: task.listId === listId,
    values: task,
    tagIds: tagIds.get(task.id) ?? [],
    fields: values.get(task.id) ?? {},
  };
}

export async function bumpRevision(tx: Transaction, task: TaskOutput, after: TaskFieldChanges): Promise<number> {
  const [item] = await tx
    .update(items)
    .set({ revision: sql`${items.revision} + 1`, updatedAt: sql`now()` })
    .where(and(eq(items.workspaceId, task.workspaceId), eq(items.id, task.id)))
    .returning({ revision: items.revision });
  if (Object.keys(after).length > 0) {
    await tx
      .update(tasks)
      .set({
        statusId: after.statusId,
        priority: after.priority,
        taskType: after.taskType,
        startDate: after.startDate,
        dueDate: after.dueDate,
        assigneeActorId: after.assigneeActorId,
        estimateMinutes: after.estimateMinutes,
      })
      .where(and(eq(tasks.workspaceId, task.workspaceId), eq(tasks.itemId, task.id)));
  }
  return RevisionRow.parse(item).revision;
}

export async function applyBulkUpdate(
  tx: Transaction,
  ctx: ExecutionContext,
  request: NormalizedBulkUpdate,
  options: BulkUpdateOptions,
): Promise<BulkUpdateTasksResponse> {
  const { core } = request.changes;
  const requestedIds = request.tasks.map((task) => task.taskId);
  const seen = await readRequested(tx, ctx.workspaceId, requestedIds);
  if (seen.length === 0) throw new DomainFailure(notFound('task'));
  const listIds = [...new Set(seen.map((row) => row.listId))];
  if (listIds.length > 1) throw new DomainFailure(validation([{ path: ['tasks'], code: TASKS_IN_DIFFERENT_LISTS }]));
  const listId = ListId.parse(listIds[0]);

  const recurring = new Set(seen.filter((row) => row.recurring).map((row) => row.id));
  const mayRecur = recurring.size > 0 && (await closesTasks(tx, ctx.workspaceId, core.statusId));
  if (mayRecur) await lockWorkspaceStructure(tx, ctx.workspaceId);
  await lockListPositions(tx, ctx.workspaceId, listId);
  const locked = await lockTasks(tx, ctx.workspaceId, requestedIds);

  const fieldWrites = await assertRequestAccepted(tx, ctx.workspaceId, listId, request);
  const tagIds = await tagIdsOf(tx, ctx.workspaceId, [...locked.keys()]);
  const values = await fieldValuesOf(
    tx,
    ctx.workspaceId,
    [...locked.keys()],
    fieldWrites.map((write) => write.fieldId),
  );

  const origin = { traceId: options.traceId, sessionId: options.sessionId };
  const changed: BulkChangedTask[] = [];
  const skipped: BulkSkippedTask[] = [];
  const unchanged: TaskId[] = [];
  const refresh: string[] = [];
  const outcomes: BulkIndexOutcome[] = [];
  const reject = (taskId: TaskId, ref: BulkSkippedTask['ref'], reason: BulkSkipReason): void => {
    if (options.mode === 'strict') throw new DomainFailure(bulkSkipError(reason, core));
    skipped.push({ id: taskId, ref, reason });
    outcomes.push({ kind: 'skipped', taskId });
  };
  for (const requested of request.tasks) {
    const task = locked.get(requested.taskId);
    if (task === undefined) {
      reject(requested.taskId, null, 'not_found');
      continue;
    }
    const plan = planBulkTask(stateOf(task, listId, tagIds, values), requested.expectedRevision, request.changes, fieldWrites);
    if (plan.kind === 'skip') {
      reject(task.id, task.ref, plan.reason);
      continue;
    }
    if (plan.kind === 'unchanged') {
      unchanged.push(task.id);
      outcomes.push({ kind: 'unchanged', taskId: task.id });
      continue;
    }
    if (plan.tags !== null) await applyTaskTags(tx, ctx, task, plan.tags.after, origin);
    if (plan.fields !== null) {
      const changes = Object.entries(plan.fields.after).map(([fieldId, value]) => ({ fieldId: FieldId.parse(fieldId), value }));
      await applyTaskFields(tx, ctx, task, changes, origin);
    }
    const revision = await bumpRevision(tx, task, plan.core.after);
    const statusAfter = plan.core.after.statusId;
    const spawned =
      mayRecur && recurring.has(task.id) && statusAfter !== undefined && (await entersClosedGroup(tx, ctx.workspaceId, task.statusId, statusAfter))
        ? await spawnOccurrence(tx, { ctx, task: { ...task, ...plan.core.after }, traceId: options.traceId, sessionId: options.sessionId, now: options.now })
        : null;
    const payload = bulkActivityPayload(plan, spawned === null ? null : { taskId: TaskId.parse(spawned.id), ref: spawned.ref });
    await tx.insert(activity).values({
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      operation: BULK_UPDATE_TASKS_OPERATION,
      itemId: task.id,
      before: payload.before,
      after: payload.after,
      revision,
      traceId: options.traceId,
      sessionId: options.sessionId,
    });
    if (plan.core.after.dueDate !== undefined || statusAfter !== undefined) refresh.push(task.id);
    changed.push({ id: task.id, ref: task.ref, revision, spawnedRef: spawned === null ? null : spawned.ref });
    outcomes.push({ kind: 'changed', taskId: task.id, spawnedId: spawned === null ? null : spawned.id });
  }
  await refreshReminderTimes(tx, ctx.workspaceId, refresh);
  await enqueueIndexing(tx, options.indexing, ctx.workspaceId, bulkIndexTargets(outcomes));
  return BulkUpdateTasksResponse.parse({ changed, skipped, unchanged });
}

export async function bulkUpdateTasksOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: BulkUpdateTasksInput,
  idempotencyKey: string,
  now: Date = new Date(),
  indexingSource: IndexingSource | null = null,
): Promise<BulkUpdateTasksResult> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'person',
    span: SPAN_NAMES.taskBulkUpdate,
    feature: FEATURES.tasks,
    operation: BULK_UPDATE_TASKS_OPERATION,
    normalize: () => normalizeBulkUpdateInput(input),
    hash: bulkHashValue,
    storedSchema: BulkUpdateTasksResponse,
    prepare: () => resolveIndexingQueue(indexingSource),
    run: async ({ tx, ctx, request, traceId, prepared: indexing }) => {
      const response = await applyBulkUpdate(tx, ctx, request, { mode: 'partial', traceId, sessionId: null, now, indexing });
      return { stored: response, fresh: response };
    },
  });
}
