import {
  CategoryColor,
  CreateStatusResponse,
  DeleteStatusResponse,
  ListId,
  ListStatus,
  ListStatusesOutput,
  notFound,
  ReorderStatusResponse,
  ReplaceStatusesResponse,
  STATUS_ERROR_CODES,
  STATUS_GROUPS,
  StatusGroup,
  StatusId,
  UpdateStatusResponse,
  validation,
  type CreateStatusInput,
  type DeleteStatusQuery,
  type ExecutionContext,
  type ExecutionContextInput,
  type ReorderStatusInput,
  type ReplaceStatusesInput,
  type UpdateStatusInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, items, statuses, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext } from '../../../shared/domain/index.ts';
import type { CreateStatusResult, DeleteStatusResult, ReorderStatusResult, ReplaceStatusesResult, UpdateStatusResult } from '../domain/results.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  assertGroupChangeAllowed,
  assertWithinLimit,
  compareStatusOrder,
  CREATE_STATUS_OPERATION,
  DELETE_STATUS_OPERATION,
  endOfGroup,
  firstOfGroup,
  normalizeCreateStatusInput,
  normalizeDeleteStatusInput,
  normalizeReorderStatusInput,
  normalizeReplaceStatusesInput,
  normalizeUpdateStatusInput,
  planReplacement,
  planStatusDeletion,
  planStatusReorder,
  REORDER_STATUS_OPERATION,
  REPLACE_STATUSES_OPERATION,
  statusNameKey,
  templateEntries,
  UPDATE_STATUS_OPERATION,
  type StatusEntry,
  type StatusUsage,
} from '../domain/statuses.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { assertListExists } from './access.ts';
import { enqueueIndexing, resolveIndexingQueue, type IndexingQueue, type IndexingSource } from '../../../shared/persistence/index.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { refreshReminderTimes } from '../../reminders/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { lockListPositions, lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import { isNameTakenViolation } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';
import { writerLocale } from '../../../shared/persistence/index.ts';

export const STATUS_NAME_UNIQUE_INDEX = 'statuses_name_unique_idx';

const StatusRow = z.object({
  id: StatusId,
  name: z.string(),
  color: CategoryColor,
  group: StatusGroup,
  position: z.string(),
  isDefault: z.boolean(),
});
type StatusRow = z.infer<typeof StatusRow>;

const STATUS_COLUMNS = {
  id: statuses.id,
  name: statuses.name,
  color: statuses.color,
  group: statuses.group,
  position: statuses.position,
  isDefault: statuses.isDefault,
};

const UsageRow = z.object({ statusId: StatusId, taskCount: z.int().min(0), archivedCount: z.int().min(0), rowCount: z.int().min(0) });
const MovedRow = z.object({ id: z.uuid(), revision: z.int().min(2) });
const CreatedRow = z.tuple([z.object({ id: StatusId })]);

function failure(path: readonly (string | number)[], code: string): DomainFailure {
  return new DomainFailure(validation([{ path: [...path], code }]));
}

function toListStatus(row: StatusRow): ListStatus {
  return ListStatus.parse({ id: row.id, name: row.name, color: row.color, group: row.group, isDefault: row.isDefault });
}

async function readStatuses(tx: Transaction, workspaceId: WorkspaceId, listId: ListId, lock: boolean): Promise<StatusRow[]> {
  const query = tx
    .select(STATUS_COLUMNS)
    .from(statuses)
    .where(and(eq(statuses.workspaceId, workspaceId), eq(statuses.listId, listId)))
    .orderBy(asc(statuses.group), asc(statuses.position), asc(statuses.id));
  const rows = lock ? await query.for('no key update') : await query;
  return rows.map((row) => StatusRow.parse(row));
}

function statusIn(rows: readonly StatusRow[], statusId: string): StatusRow {
  const found = rows.find((row) => row.id === statusId);
  if (found === undefined) throw new DomainFailure(notFound('status'));
  return found;
}

async function syncGroupDefaults(tx: Transaction, workspaceId: WorkspaceId, listId: ListId): Promise<void> {
  const rows = await readStatuses(tx, workspaceId, listId, false);
  const firsts = STATUS_GROUPS.flatMap((group) => {
    const first = firstOfGroup(rows, group);
    return first === undefined ? [] : [first.id];
  });
  const inList = and(eq(statuses.workspaceId, workspaceId), eq(statuses.listId, listId));
  await tx
    .update(statuses)
    .set({ isDefault: false })
    .where(and(inList, eq(statuses.isDefault, true), notInArray(statuses.id, firsts)));
  await tx
    .update(statuses)
    .set({ isDefault: true })
    .where(and(inList, eq(statuses.isDefault, false), inArray(statuses.id, firsts)));
}

async function usageOf(tx: Transaction, workspaceId: WorkspaceId, listId: ListId): Promise<Map<string, { taskCount: number; archivedCount: number; rowCount: number }>> {
  const rows = await tx
    .select({
      statusId: tasks.statusId,
      taskCount: sql<number>`(count(*) filter (where ${items.deletedAt} is null and ${items.archivedAt} is null))::int`,
      archivedCount: sql<number>`(count(*) filter (where ${items.deletedAt} is null and ${items.archivedAt} is not null))::int`,
      rowCount: sql<number>`(count(*))::int`,
    })
    .from(tasks)
    .innerJoin(items, and(eq(items.workspaceId, tasks.workspaceId), eq(items.id, tasks.itemId)))
    .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.listId, listId)))
    .groupBy(tasks.statusId);
  return new Map(rows.map((raw) => UsageRow.parse(raw)).map(({ statusId, ...usage }) => [statusId, usage]));
}

interface LockedTask {
  readonly id: string;
  readonly statusId: string;
  readonly deleted: boolean;
}

const LockedTaskRow = z.object({ id: z.uuid(), statusId: z.uuid(), deleted: z.boolean() });

async function lockTasksOf(tx: Transaction, workspaceId: WorkspaceId, statusIds: readonly string[]): Promise<LockedTask[]> {
  if (statusIds.length === 0) return [];
  const rows = await tx
    .select({ id: items.id, statusId: tasks.statusId, deleted: sql<boolean>`${items.deletedAt} is not null` })
    .from(items)
    .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .where(and(eq(items.workspaceId, workspaceId), inArray(tasks.statusId, [...statusIds])))
    .orderBy(asc(items.id))
    .for('no key update');
  return rows.map((row) => LockedTaskRow.parse(row));
}

function usageFrom(locked: readonly LockedTask[], statusId: string): StatusUsage {
  const mine = locked.filter((task) => task.statusId === statusId);
  return { live: mine.filter((task) => !task.deleted).length, rows: mine.length };
}

async function lockDoomed(tx: Transaction, workspaceId: WorkspaceId, listId: ListId, statusIds: readonly string[]): Promise<string[]> {
  if (statusIds.length === 0) return [];
  const rows = await tx
    .select({ id: statuses.id })
    .from(statuses)
    .where(and(eq(statuses.workspaceId, workspaceId), eq(statuses.listId, listId), inArray(statuses.id, [...statusIds])))
    .orderBy(asc(statuses.id))
    .for('update');
  return rows.map((row) => row.id);
}

interface Move {
  readonly from: string;
  readonly to: string;
}

async function moveTasks(
  tx: Transaction,
  ctx: ExecutionContext,
  operation: string,
  traceId: string | null,
  indexing: IndexingQueue | null,
  locked: readonly LockedTask[],
  moves: readonly Move[],
): Promise<number> {
  for (const move of moves) {
    await tx
      .update(tasks)
      .set({ statusId: move.to })
      .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.statusId, move.from)));
  }
  const target = new Map(moves.map((move) => [move.from, move.to]));
  const live = locked.filter((task) => !task.deleted && target.has(task.statusId));
  if (live.length === 0) return 0;
  const bumped = await tx
    .update(items)
    .set({ revision: sql`${items.revision} + 1`, updatedAt: sql`now()` })
    .where(and(eq(items.workspaceId, ctx.workspaceId), inArray(items.id, live.map((task) => task.id))))
    .returning({ id: items.id, revision: items.revision });
  const revisions = new Map(bumped.map((raw) => MovedRow.parse(raw)).map((row) => [row.id, row.revision]));
  const rows = live.map((task) => ({
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorId,
    operation,
    itemId: task.id,
    before: { statusId: task.statusId },
    after: { statusId: StatusId.parse(target.get(task.statusId)) },
    revision: z.int().min(2).parse(revisions.get(task.id)),
    traceId,
    sessionId: null,
  }));
  await tx.insert(activity).values(rows);
  const ids = live.map((task) => task.id);
  await refreshReminderTimes(tx, ctx.workspaceId, ids);
  await enqueueIndexing(tx, indexing, ctx.workspaceId, ids);
  return live.length;
}

async function liveTaskIdsOf(tx: Transaction, workspaceId: WorkspaceId, statusIds: readonly string[]): Promise<string[]> {
  if (statusIds.length === 0) return [];
  const rows = await tx
    .select({ id: items.id })
    .from(items)
    .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .where(and(eq(items.workspaceId, workspaceId), inArray(tasks.statusId, [...statusIds]), isNull(items.deletedAt)))
    .orderBy(asc(items.id));
  return rows.map((row) => row.id);
}

async function listActivity(
  tx: Transaction,
  ctx: ExecutionContext,
  operation: string,
  traceId: string | null,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): Promise<void> {
  await tx.insert(activity).values({
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorId,
    operation,
    itemId: null,
    before,
    after,
    revision: null,
    traceId,
    sessionId: null,
  });
}

function nameTaken(): DomainFailure {
  return failure(['name'], STATUS_ERROR_CODES.nameTaken);
}

function assertNameFree(rows: readonly StatusRow[], name: string, exceptId: string | null): void {
  const key = statusNameKey(name);
  if (rows.some((row) => row.id !== exceptId && statusNameKey(row.name) === key)) throw nameTaken();
}

async function guardName<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (isNameTakenViolation(error, STATUS_NAME_UNIQUE_INDEX)) throw nameTaken();
    throw error;
  }
}

async function reread(tx: Transaction, workspaceId: WorkspaceId, listId: ListId, statusId: string): Promise<ListStatus> {
  return toListStatus(statusIn(await readStatuses(tx, workspaceId, listId, false), statusId));
}

export async function listStatuses(db: Database, context: ExecutionContextInput, listId: string): Promise<ListStatusesOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.statusList, spanAttributes(ctx, FEATURES.statuses), async () =>
    inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const id = ListId.safeParse(listId);
      if (!id.success) throw new DomainFailure(notFound('list'));
      await assertListExists(tx, ctx.workspaceId, id.data);
      const rows = await readStatuses(tx, ctx.workspaceId, id.data, false);
      const usage = await usageOf(tx, ctx.workspaceId, id.data);
      return ListStatusesOutput.parse({
        items: rows.map((row) => {
          const used = usage.get(row.id);
          return { ...toListStatus(row), taskCount: used?.taskCount ?? 0, archivedCount: used?.archivedCount ?? 0 };
        }),
      });
    }),
  );
}

export function createStatusOutcome(
  db: Database,
  context: ExecutionContextInput,
  listId: string,
  input: CreateStatusInput,
  idempotencyKey: string,
): Promise<CreateStatusResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.statusCreate,
      operation: CREATE_STATUS_OPERATION,
      normalize: () => normalizeCreateStatusInput(listId, input),
      responseSchema: CreateStatusResponse,
      run: async (tx, ctx, request, traceId) => {
        await assertListExists(tx, ctx.workspaceId, request.listId);
        await lockListPositions(tx, ctx.workspaceId, request.listId);
        const rows = await readStatuses(tx, ctx.workspaceId, request.listId, true);
        assertWithinLimit(rows.length + 1);
        assertNameFree(rows, request.name, null);
        const created = await guardName(() =>
          tx
            .insert(statuses)
            .values({
              workspaceId: ctx.workspaceId,
              listId: request.listId,
              name: request.name,
              color: request.color,
              group: request.group,
              position: endOfGroup(rows, request.group),
            })
            .returning({ id: statuses.id }),
        );
        const id = CreatedRow.parse(created)[0].id;
        await syncGroupDefaults(tx, ctx.workspaceId, request.listId);
        const status = await reread(tx, ctx.workspaceId, request.listId, id);
        await listActivity(tx, ctx, CREATE_STATUS_OPERATION, traceId, null, { listId: request.listId, ...status });
        return status;
      },
    },
    FEATURES.statuses,
  );
}

export async function updateStatusOutcome(
  db: Database,
  context: ExecutionContextInput,
  listId: string,
  statusId: string,
  input: UpdateStatusInput,
  idempotencyKey: string,
  indexingSource: IndexingSource | null = null,
): Promise<UpdateStatusResult> {
  const indexing = await resolveIndexingQueue(indexingSource);
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.statusUpdate,
      operation: UPDATE_STATUS_OPERATION,
      normalize: () => normalizeUpdateStatusInput(listId, statusId, input),
      responseSchema: UpdateStatusResponse,
      run: async (tx, ctx, request, traceId) => {
        await assertListExists(tx, ctx.workspaceId, request.listId);
        await lockListPositions(tx, ctx.workspaceId, request.listId);
        const rows = await readStatuses(tx, ctx.workspaceId, request.listId, true);
        const current = statusIn(rows, request.statusId);
        const name = request.name ?? current.name;
        const color = request.color ?? current.color;
        const group = request.group ?? current.group;
        const changed = { name: name !== current.name, color: color !== current.color, group: group !== current.group };
        if (!changed.name && !changed.color && !changed.group) return toListStatus(current);
        if (changed.name) assertNameFree(rows, name, current.id);
        if (changed.group) assertGroupChangeAllowed(rows, current.id, group);
        const position = changed.group ? endOfGroup(rows, group, current.id) : current.position;
        await guardName(() =>
          tx
            .update(statuses)
            .set({ name, color, group, position, ...(changed.group ? { isDefault: false } : {}) })
            .where(and(eq(statuses.workspaceId, ctx.workspaceId), eq(statuses.id, current.id))),
        );
        await syncGroupDefaults(tx, ctx.workspaceId, request.listId);
        if (changed.name || changed.group) {
          const taskIds = await liveTaskIdsOf(tx, ctx.workspaceId, [current.id]);
          if (changed.group) await refreshReminderTimes(tx, ctx.workspaceId, taskIds);
          await enqueueIndexing(tx, indexing, ctx.workspaceId, taskIds);
        }
        const pick = (values: { name: string; color: string; group: string }) => ({
          id: current.id,
          listId: request.listId,
          ...(changed.name ? { name: values.name } : {}),
          ...(changed.color ? { color: values.color } : {}),
          ...(changed.group ? { group: values.group } : {}),
        });
        await listActivity(tx, ctx, UPDATE_STATUS_OPERATION, traceId, pick(current), pick({ name, color, group }));
        return reread(tx, ctx.workspaceId, request.listId, current.id);
      },
    },
    FEATURES.statuses,
  );
}

export function reorderStatusOutcome(
  db: Database,
  context: ExecutionContextInput,
  listId: string,
  statusId: string,
  input: ReorderStatusInput,
  idempotencyKey: string,
): Promise<ReorderStatusResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.statusReorder,
      operation: REORDER_STATUS_OPERATION,
      normalize: () => normalizeReorderStatusInput(listId, statusId, input),
      responseSchema: ReorderStatusResponse,
      run: async (tx, ctx, request, traceId) => {
        await assertListExists(tx, ctx.workspaceId, request.listId);
        await lockListPositions(tx, ctx.workspaceId, request.listId);
        const rows = await readStatuses(tx, ctx.workspaceId, request.listId, true);
        const current = statusIn(rows, request.statusId);
        const plan = planStatusReorder(
          rows.filter((row) => row.group === current.group),
          request,
        );
        if (plan.unchanged) return toListStatus(current);
        for (const update of plan.updates) {
          await tx
            .update(statuses)
            .set({ position: update.position })
            .where(and(eq(statuses.workspaceId, ctx.workspaceId), eq(statuses.id, update.id)));
        }
        await syncGroupDefaults(tx, ctx.workspaceId, request.listId);
        await listActivity(
          tx,
          ctx,
          REORDER_STATUS_OPERATION,
          traceId,
          { id: current.id, listId: request.listId, position: current.position },
          { id: current.id, listId: request.listId, position: plan.position, beforeStatusId: request.beforeStatusId, afterStatusId: request.afterStatusId },
        );
        return reread(tx, ctx.workspaceId, request.listId, current.id);
      },
    },
    FEATURES.statuses,
  );
}

export async function deleteStatusOutcome(
  db: Database,
  context: ExecutionContextInput,
  listId: string,
  statusId: string,
  query: DeleteStatusQuery,
  idempotencyKey: string,
  indexingSource: IndexingSource | null = null,
): Promise<DeleteStatusResult> {
  const indexing = await resolveIndexingQueue(indexingSource);
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.statusDelete,
      operation: DELETE_STATUS_OPERATION,
      normalize: () => normalizeDeleteStatusInput(listId, statusId, query),
      responseSchema: DeleteStatusResponse,
      run: async (tx, ctx, request, traceId) => {
        await assertListExists(tx, ctx.workspaceId, request.listId);
        await lockWorkspaceStructure(tx, ctx.workspaceId);
        await lockListPositions(tx, ctx.workspaceId, request.listId);
        if ((await lockDoomed(tx, ctx.workspaceId, request.listId, [request.statusId])).length === 0) throw new DomainFailure(notFound('status'));
        const rows = await readStatuses(tx, ctx.workspaceId, request.listId, true);
        const doomed = statusIn(rows, request.statusId);
        if (request.targetStatusId !== null && !rows.some((row) => row.id === request.targetStatusId)) {
          const [elsewhere] = await tx
            .select({ id: statuses.id })
            .from(statuses)
            .where(and(eq(statuses.workspaceId, ctx.workspaceId), eq(statuses.id, request.targetStatusId)));
          if (elsewhere === undefined) throw new DomainFailure(notFound('status'));
          throw failure(['targetStatusId'], STATUS_ERROR_CODES.statusOutsideList);
        }
        const locked = await lockTasksOf(tx, ctx.workspaceId, [doomed.id]);
        const target = planStatusDeletion(rows, doomed, request.targetStatusId, usageFrom(locked, doomed.id));
        const movedCount = target === null ? 0 : await moveTasks(tx, ctx, DELETE_STATUS_OPERATION, traceId, indexing, locked, [{ from: doomed.id, to: target }]);
        await tx.delete(statuses).where(and(eq(statuses.workspaceId, ctx.workspaceId), eq(statuses.id, doomed.id)));
        await syncGroupDefaults(tx, ctx.workspaceId, request.listId);
        await listActivity(
          tx,
          ctx,
          DELETE_STATUS_OPERATION,
          traceId,
          { id: doomed.id, listId: request.listId, name: doomed.name, color: doomed.color, group: doomed.group },
          { targetStatusId: target, movedCount },
        );
        return DeleteStatusResponse.parse({ id: doomed.id, movedCount });
      },
    },
    FEATURES.statuses,
  );
}

async function sourceEntries(tx: Transaction, ctx: ExecutionContext, source: { kind: 'template'; templateId: string } | { kind: 'list'; listId: ListId }): Promise<StatusEntry[]> {
  const { workspaceId } = ctx;
  if (source.kind === 'template') return templateEntries(source.templateId, await writerLocale(tx, ctx));
  await assertListExists(tx, workspaceId, source.listId);
  const rows = await readStatuses(tx, workspaceId, source.listId, false);
  return [...rows].sort(compareStatusOrder).map((row) => ({ name: row.name, color: row.color, group: row.group }));
}

export async function replaceStatusesOutcome(
  db: Database,
  context: ExecutionContextInput,
  listId: string,
  input: ReplaceStatusesInput,
  idempotencyKey: string,
  indexingSource: IndexingSource | null = null,
): Promise<ReplaceStatusesResult> {
  const indexing = await resolveIndexingQueue(indexingSource);
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.statusReplace,
      operation: REPLACE_STATUSES_OPERATION,
      normalize: () => normalizeReplaceStatusesInput(listId, input),
      responseSchema: ReplaceStatusesResponse,
      run: async (tx, ctx, request, traceId) => {
        await assertListExists(tx, ctx.workspaceId, request.listId);
        await lockWorkspaceStructure(tx, ctx.workspaceId);
        await lockListPositions(tx, ctx.workspaceId, request.listId);
        const next = await sourceEntries(tx, ctx, request.source);
        const rows = await readStatuses(tx, ctx.workspaceId, request.listId, true);
        const counts = await usageOf(tx, ctx.workspaceId, request.listId);
        const current = (usage: (id: string) => StatusUsage) => rows.map((row) => ({ id: row.id, name: row.name, group: row.group, usage: usage(row.id) }));
        const draft = planReplacement(
          current((id) => {
            const used = counts.get(id);
            return { live: (used?.taskCount ?? 0) + (used?.archivedCount ?? 0), rows: used?.rowCount ?? 0 };
          }),
          next,
        );
        const removedIds = draft.removed.map((removed) => removed.id);
        await lockDoomed(tx, ctx.workspaceId, request.listId, removedIds);
        const locked = await lockTasksOf(tx, ctx.workspaceId, removedIds);
        const plan = planReplacement(
          current((id) => usageFrom(locked, id)),
          next,
        );
        for (const id of removedIds) {
          await tx
            .update(statuses)
            .set({ name: `~${id}` })
            .where(and(eq(statuses.workspaceId, ctx.workspaceId), eq(statuses.id, id)));
        }
        const renamed: string[] = [];
        const ids: string[] = [];
        for (const entry of plan.entries) {
          if (entry.keptId !== null) {
            const keptId = entry.keptId;
            if (rows.some((row) => row.id === keptId && row.name !== entry.name)) renamed.push(keptId);
            await tx
              .update(statuses)
              .set({ name: entry.name, color: entry.color, position: entry.position })
              .where(and(eq(statuses.workspaceId, ctx.workspaceId), eq(statuses.id, keptId)));
            ids.push(keptId);
            continue;
          }
          const created = await tx
            .insert(statuses)
            .values({ workspaceId: ctx.workspaceId, listId: request.listId, name: entry.name, color: entry.color, group: entry.group, position: entry.position })
            .returning({ id: statuses.id });
          ids.push(CreatedRow.parse(created)[0].id);
        }
        const moves = plan.removed.flatMap((removed) => (removed.targetIndex === null ? [] : [{ from: removed.id, to: StatusId.parse(ids[removed.targetIndex]) }]));
        const movedCount = await moveTasks(tx, ctx, REPLACE_STATUSES_OPERATION, traceId, indexing, locked, moves);
        if (removedIds.length > 0) {
          await tx.delete(statuses).where(and(eq(statuses.workspaceId, ctx.workspaceId), inArray(statuses.id, removedIds)));
        }
        await syncGroupDefaults(tx, ctx.workspaceId, request.listId);
        await enqueueIndexing(tx, indexing, ctx.workspaceId, await liveTaskIdsOf(tx, ctx.workspaceId, renamed));
        const items = (await readStatuses(tx, ctx.workspaceId, request.listId, false)).map(toListStatus);
        await listActivity(
          tx,
          ctx,
          REPLACE_STATUSES_OPERATION,
          traceId,
          { listId: request.listId, statuses: rows.map(toListStatus) },
          { listId: request.listId, source: request.source, statuses: items, movedCount },
        );
        return ReplaceStatusesResponse.parse({ items, movedCount });
      },
    },
    FEATURES.statuses,
  );
}
