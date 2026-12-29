import {
  ListId,
  notFound,
  PlanDecisionResponse,
  PlanId,
  StatusGroup,
  StatusId,
  type ExecutionContext,
  type ExecutionContextInput,
  type PlanMoveOperation,
  type PlanOutcome,
  type PlanState,
  type TaskRef,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, items, mutationPlans, statuses, tasks, type Database } from '@physalis/db';
import { ATTRIBUTES, SPAN_NAMES } from '@physalis/telemetry';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { requestIndexOf } from '../../tasks/index.ts';
import { normalizeBulkUpdateInput } from '../../tasks/index.ts';
import type { PlanDecisionResult } from '../domain/results.ts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import {
  APPROVE_PLAN_OPERATION,
  appliedOutcome,
  failedOutcome,
  moveStatusMap,
  planDecision,
  REJECT_PLAN_OPERATION,
  updateGroups,
  type PlanTaskNow,
} from '../domain/plans.ts';
import { archiveTasksInTransaction } from '../../tasks/index.ts';
import { applyBulkUpdate } from '../../tasks/index.ts';
import { executeIdempotentWrite } from '../../../shared/persistence/index.ts';
import { resolveIndexingQueue, type IndexingQueue, type IndexingSource } from '../../../shared/persistence/index.ts';
import { listStatuses, moveTasksInTransaction } from '../../tasks/index.ts';
import { PlanRow, readPlanRow, toPlanOutput } from './read-plans.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import { lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';
import { UPDATED_BY_ACTOR_ID } from '../../../shared/persistence/index.ts';

type Decision = 'approve' | 'reject';

const SourceStatusRow = z.object({ id: StatusId, group: StatusGroup });

async function sourceStatuses(tx: Transaction, workspaceId: WorkspaceId, listIds: readonly string[]) {
  const rows = await tx
    .select({ id: statuses.id, group: statuses.group })
    .from(statuses)
    .where(and(eq(statuses.workspaceId, workspaceId), inArray(statuses.listId, [...new Set(listIds)])));
  return rows.map((row) => SourceStatusRow.parse(row));
}

interface Applied {
  readonly tasks: number;
  readonly spawnedRefs: TaskRef[];
}

async function applyBody(tx: Transaction, ctx: ExecutionContext, plan: PlanRow, traceId: string | null, indexing: IndexingQueue | null, now: Date): Promise<Applied> {
  const requested = plan.operations.map((operation) => ({ taskId: operation.taskId, expectedRevision: operation.expectedRevision }));
  switch (plan.kind) {
    case 'archive': {
      const response = await archiveTasksInTransaction(
        tx,
        ctx,
        { tasks: requested },
        requestIndexOf(requested.map((item) => item.taskId)),
        traceId,
        plan.sessionId,
      );
      return { tasks: response.archived.length, spawnedRefs: [] };
    }
    case 'move': {
      const moves = plan.operations.filter((operation): operation is PlanMoveOperation => operation.kind === 'move');
      const toListId = ListId.parse(moves.map((operation) => operation.toListId)[0]);
      const statusMap = moveStatusMap(
        plan.operations,
        await sourceStatuses(
          tx,
          ctx.workspaceId,
          moves.map((operation) => operation.fromListId),
        ),
        await listStatuses(tx, ctx.workspaceId, toListId),
      );
      const response = await moveTasksInTransaction(tx, ctx, { tasks: requested, toListId, statusMap }, traceId, indexing, plan.sessionId);
      return { tasks: response.moved.length, spawnedRefs: [] };
    }
    case 'bulk_update': {
      let tasks = 0;
      const spawnedRefs: TaskRef[] = [];
      for (const group of updateGroups(plan.operations)) {
        const request = normalizeBulkUpdateInput({ tasks: group.tasks, changes: group.changes });
        const response = await applyBulkUpdate(tx, ctx, request, { mode: 'strict', traceId, sessionId: plan.sessionId, now, indexing });
        tasks += response.changed.length;
        spawnedRefs.push(...response.changed.flatMap((task) => (task.spawnedRef === null ? [] : [task.spawnedRef])));
      }
      return { tasks, spawnedRefs };
    }
  }
}

const TaskNowRow = z.object({ id: z.uuid(), revision: z.int().min(1), archived: z.boolean(), actorId: z.uuid().nullable(), at: z.date() });

async function tasksNow(tx: Transaction, workspaceId: WorkspaceId, taskIds: readonly string[]): Promise<Map<string, PlanTaskNow>> {
  const rows = await tx
    .select({
      id: items.id,
      revision: items.revision,
      archived: sql<boolean>`${items.archivedAt} is not null`,
      actorId: UPDATED_BY_ACTOR_ID,
      at: items.updatedAt,
    })
    .from(items)
    .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .where(and(eq(items.workspaceId, workspaceId), isNull(items.deletedAt), inArray(items.id, [...taskIds])));
  return new Map(
    rows
      .map((row) => TaskNowRow.parse(row))
      .map((row) => [row.id, { revision: row.revision, archived: row.archived, actorId: row.actorId, at: row.at.toISOString() }]),
  );
}

async function applyPlan(tx: Transaction, ctx: ExecutionContext, plan: PlanRow, traceId: string | null, indexing: IndexingQueue | null, now: Date): Promise<PlanOutcome> {
  await lockWorkspaceStructure(tx, ctx.workspaceId);
  try {
    const applied = await tx.transaction((savepoint) => applyBody(savepoint, ctx, plan, traceId, indexing, now));
    return appliedOutcome(plan.operations.length, applied.tasks, applied.spawnedRefs);
  } catch (error) {
    if (!(error instanceof DomainFailure)) throw error;
    const current = await tasksNow(
      tx,
      ctx.workspaceId,
      plan.operations.map((operation) => operation.taskId),
    );
    return failedOutcome(plan.operations, current, error.error);
  }
}

async function recordDecision(
  tx: Transaction,
  ctx: ExecutionContext,
  plan: PlanRow,
  decision: { readonly operation: string; readonly state: PlanState; readonly outcome: PlanOutcome | null; readonly now: Date; readonly traceId: string | null },
): Promise<PlanRow> {
  await tx
    .update(mutationPlans)
    .set({ state: decision.state, decidedByActorId: ctx.actorId, decidedAt: decision.now, outcome: decision.outcome })
    .where(and(eq(mutationPlans.workspaceId, ctx.workspaceId), eq(mutationPlans.id, plan.id)));
  await tx.insert(activity).values({
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorId,
    operation: decision.operation,
    itemId: null,
    before: { state: 'pending' },
    after: { planId: plan.id, state: decision.state },
    traceId: decision.traceId,
    sessionId: plan.sessionId,
  });
  return PlanRow.parse({ ...plan, state: decision.state, decidedByActorId: ctx.actorId, decidedAt: decision.now, outcome: decision.outcome });
}

async function decidePlan(
  db: Database,
  context: ExecutionContextInput,
  planId: string,
  idempotencyKey: string,
  now: Date,
  action: Decision,
  indexingSource: IndexingSource | null,
): Promise<PlanDecisionResult> {
  const operation = action === 'approve' ? APPROVE_PLAN_OPERATION : REJECT_PLAN_OPERATION;
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'person',
    span: action === 'approve' ? SPAN_NAMES.planApprove : SPAN_NAMES.planReject,
    feature: FEATURES.plans,
    operation,
    normalize: () => parseOrFail(PlanId, planId, ['planId']),
    hash: (id) => ({ planId: id }),
    storedSchema: PlanDecisionResponse,
    prepare: () => (action === 'approve' ? resolveIndexingQueue(indexingSource) : Promise.resolve(null)),
    run: async ({ tx, ctx, request: id, traceId, span, prepared: indexing }) => {
      const plan = await readPlanRow(tx, ctx.workspaceId, id, true);
      if (plan === undefined) throw new DomainFailure(notFound('plan'));
      span.setAttribute(ATTRIBUTES.sessionId, plan.sessionId);
      const next = planDecision(plan.state, plan.expiresAt, now);
      let row = plan;
      if (next === 'expire') row = await recordDecision(tx, ctx, plan, { operation, state: 'expired', outcome: null, now, traceId });
      else if (next === 'decide' && action === 'reject') row = await recordDecision(tx, ctx, plan, { operation, state: 'rejected', outcome: null, now, traceId });
      else if (next === 'decide') {
        const outcome = await applyPlan(tx, ctx, plan, traceId, indexing, now);
        row = await recordDecision(tx, ctx, plan, { operation, state: outcome.kind, outcome, now, traceId });
      }
      const response = PlanDecisionResponse.parse({ plan: toPlanOutput(row, now), changed: next !== 'unchanged' });
      return { stored: response, fresh: response };
    },
  });
}

export function approvePlanOutcome(
  db: Database,
  context: ExecutionContextInput,
  planId: string,
  idempotencyKey: string,
  now: Date = new Date(),
  indexingSource: IndexingSource | null = null,
): Promise<PlanDecisionResult> {
  return decidePlan(db, context, planId, idempotencyKey, now, 'approve', indexingSource);
}

export function rejectPlanOutcome(db: Database, context: ExecutionContextInput, planId: string, idempotencyKey: string, now: Date = new Date()): Promise<PlanDecisionResult> {
  return decidePlan(db, context, planId, idempotencyKey, now, 'reject', null);
}
