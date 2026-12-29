import {
  FieldType,
  ListId,
  notFound,
  TagId,
  UndoBulkUpdateTasksResponse,
  type ExecutionContextInput,
  type FieldValue,
  TaskOutput,
  type UndoBulkResult,
  type UndoBulkUpdateTasksInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, fieldDefs, fieldLists, fieldOptions, tags, type Database } from '@physalis/db';
import { SPAN_NAMES } from '@physalis/telemetry';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
  BULK_UPDATE_TASKS_OPERATION,
  bulkActivityPayload,
  BulkRecordSide,
  normalizeUndoBulkInput,
  planUndoBulkTask,
  UNDO_BULK_UPDATE_TASKS_OPERATION,
  undoBulkIndexTargets,
  type BulkRecord,
  type UndoBulkCatalog,
} from '../domain/bulk-update.ts';
import type { UndoBulkUpdateTasksResult } from '../domain/results.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { formerStatuses } from '../../hierarchy/index.ts';
import { bumpRevision, lockTasks, readRequested } from './bulk-update-tasks.ts';
import { executeIdempotentWrite } from '../../../shared/persistence/index.ts';
import { enqueueIndexing, resolveIndexingQueue, type IndexingSource } from '../../../shared/persistence/index.ts';
import { refreshReminderTimes } from '../../reminders/index.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import { lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import { fieldValuesOf, tagIdsOf } from './task-facets.ts';
import { applyTaskFields } from '../../task-content/index.ts';
import { lockListsInOrder } from './task-places.ts';
import { applyTaskTags } from '../../task-content/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

const RecordRow = z.object({ itemId: z.uuid(), revision: z.int().min(1), before: BulkRecordSide, after: BulkRecordSide });

async function bulkRecords(tx: Transaction, workspaceId: WorkspaceId, taskIds: readonly string[]) {
  const rows = await tx
    .select({ itemId: activity.itemId, revision: activity.revision, before: activity.before, after: activity.after })
    .from(activity)
    .where(and(eq(activity.workspaceId, workspaceId), eq(activity.operation, BULK_UPDATE_TASKS_OPERATION), inArray(activity.itemId, [...taskIds])));
  const records = new Map<string, BulkRecord>(
    rows.map((row) => RecordRow.parse(row)).map((record) => [`${record.itemId}@${String(record.revision)}`, { before: record.before, after: record.after }]),
  );
  return (itemId: string, revision: number): BulkRecord | undefined => records.get(`${itemId}@${String(revision)}`);
}

const DefRow = z.object({ id: z.uuid(), type: FieldType });
const ActiveRow = z.object({ listId: ListId, fieldId: z.uuid() });

async function lockCatalog(
  tx: Transaction,
  workspaceId: WorkspaceId,
  records: readonly BulkRecord[],
  statusIds: ReadonlySet<string>,
): Promise<(listId: ListId) => UndoBulkCatalog> {
  const tagIds = [...new Set(records.flatMap((record) => record.before.tagIds ?? []))];
  const fieldIds = [...new Set(records.flatMap((record) => Object.keys(record.after.fields ?? {})))];
  const existingTags =
    tagIds.length === 0
      ? []
      : await tx
          .select({ id: tags.id })
          .from(tags)
          .where(and(eq(tags.workspaceId, workspaceId), inArray(tags.id, tagIds)))
          .orderBy(asc(tags.id))
          .for('key share');
  const defs =
    fieldIds.length === 0
      ? []
      : (
          await tx
            .select({ id: fieldDefs.id, type: fieldDefs.type })
            .from(fieldDefs)
            .where(and(eq(fieldDefs.workspaceId, workspaceId), inArray(fieldDefs.id, fieldIds)))
            .orderBy(asc(fieldDefs.id))
            .for('key share')
        ).map((row) => DefRow.parse(row));
  const typeOf = new Map(defs.map((def) => [def.id, def.type]));
  const known = [...typeOf.keys()];
  const active =
    known.length === 0
      ? []
      : (
          await tx
            .select({ listId: fieldLists.listId, fieldId: fieldLists.fieldId })
            .from(fieldLists)
            .where(and(eq(fieldLists.workspaceId, workspaceId), inArray(fieldLists.fieldId, known)))
        ).map((row) => ActiveRow.parse(row));
  const options =
    known.length === 0
      ? []
      : await tx
          .select({ id: fieldOptions.id })
          .from(fieldOptions)
          .where(and(eq(fieldOptions.workspaceId, workspaceId), inArray(fieldOptions.fieldId, known)));
  const catalog = {
    tagIds: new Set(existingTags.map((row) => TagId.parse(row.id))),
    optionIds: new Set(options.map((row) => row.id)),
  };
  return (listId) => ({
    ...catalog,
    statusIds,
    activeFields: new Map(active.filter((row) => row.listId === listId).flatMap((row) => [[row.fieldId, FieldType.parse(typeOf.get(row.fieldId))] as const])),
  });
}

export async function undoBulkUpdateTasksOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: UndoBulkUpdateTasksInput,
  idempotencyKey: string,
  indexingSource: IndexingSource | null = null,
): Promise<UndoBulkUpdateTasksResult> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'person',
    span: SPAN_NAMES.taskBulkUpdateUndo,
    feature: FEATURES.tasks,
    operation: UNDO_BULK_UPDATE_TASKS_OPERATION,
    normalize: () => normalizeUndoBulkInput(input),
    hash: (request) => request,
    storedSchema: UndoBulkUpdateTasksResponse,
    prepare: () => resolveIndexingQueue(indexingSource),
    run: async ({ tx, ctx, request, traceId, prepared: indexing }) => {
      await lockWorkspaceStructure(tx, ctx.workspaceId);
      const requestedIds = request.steps.map((step) => step.taskId);
      const seen = await readRequested(tx, ctx.workspaceId, requestedIds);
      if (seen.length !== requestedIds.length) throw new DomainFailure(notFound('task'));
      await lockListsInOrder(
        tx,
        ctx.workspaceId,
        seen.map((row) => row.listId),
      );
      const statusIds = await formerStatuses(tx, ctx.workspaceId, and(eq(activity.operation, BULK_UPDATE_TASKS_OPERATION), inArray(activity.itemId, requestedIds)), true);
      const locked = await lockTasks(tx, ctx.workspaceId, requestedIds);

      const record = await bulkRecords(tx, ctx.workspaceId, requestedIds);
      const records = request.steps.flatMap((step) => record(step.taskId, step.revision) ?? []);
      const catalogFor = await lockCatalog(tx, ctx.workspaceId, records, statusIds);
      const fieldIds = [...new Set(records.flatMap((item) => Object.keys(item.after.fields ?? {})))];
      const tagIds = await tagIdsOf(tx, ctx.workspaceId, requestedIds);
      const values = await fieldValuesOf(tx, ctx.workspaceId, requestedIds, fieldIds);

      const items: UndoBulkResult[] = [];
      const refresh: string[] = [];
      for (const step of request.steps) {
        const task = TaskOutput.parse(locked.get(step.taskId));
        const current = { tagIds: tagIds.get(task.id) ?? [], fields: values.get(task.id) ?? {} };
        const plan = planUndoBulkTask(
          { id: task.id, ref: task.ref, revision: task.revision, archived: task.archivedAt !== null, inList: true, values: task, ...current },
          step.revision,
          record(step.taskId, step.revision),
          catalogFor(task.listId),
        );
        const restore = plan.restore;
        if (restore === null) {
          items.push({ id: task.id, ref: task.ref, effect: 'kept', reason: 'changed_after_bulk', keptOccurrence: plan.keptOccurrence });
          continue;
        }
        const origin = { traceId, sessionId: null };
        if (restore.tagIds !== null) await applyTaskTags(tx, ctx, task, restore.tagIds, origin);
        if (restore.fields.length > 0) await applyTaskFields(tx, ctx, task, restore.fields, origin);
        const revision = await bumpRevision(tx, task, restore.core.after);
        const fieldsBefore: Record<string, FieldValue | null> = Object.fromEntries(restore.fields.map((write) => [write.fieldId, current.fields[write.fieldId] ?? null]));
        const payload = bulkActivityPayload(
          {
            core: restore.core,
            tags: restore.tagIds === null ? null : { before: current.tagIds, after: restore.tagIds },
            fields: restore.fields.length === 0 ? null : { before: fieldsBefore, after: Object.fromEntries(restore.fields.map((write) => [write.fieldId, write.value])) },
          },
          null,
        );
        await tx.insert(activity).values({
          workspaceId: ctx.workspaceId,
          actorId: ctx.actorId,
          operation: UNDO_BULK_UPDATE_TASKS_OPERATION,
          itemId: task.id,
          before: payload.before,
          after: payload.after,
          revision,
          traceId,
          sessionId: null,
        });
        if (restore.core.after.dueDate !== undefined || restore.core.after.statusId !== undefined) refresh.push(task.id);
        items.push({ id: task.id, ref: task.ref, effect: 'restored', reason: null, keptOccurrence: plan.keptOccurrence });
      }
      await refreshReminderTimes(tx, ctx.workspaceId, refresh);
      await enqueueIndexing(tx, indexing, ctx.workspaceId, undoBulkIndexTargets(items));
      const response = UndoBulkUpdateTasksResponse.parse({ items });
      return { stored: response, fresh: response };
    },
  });
}
