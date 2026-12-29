import {
  ActorId,
  AgentSessionId,
  ListPlansOutput,
  notFound,
  PlanId,
  PlanKind,
  PlanLabels,
  PlanOperation,
  PlanOutcome,
  PlanOutput,
  PlanState,
  type ExecutionContext,
  type ExecutionContextInput,
  type ListPlansInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { agentSessions, mutationPlans, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, count, desc, eq, gt, lte, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext, type ReadScope } from '../../../shared/domain/index.ts';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { PlanCursorKey } from '../domain/cursor.ts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { effectivePlanState, normalizeListPlansInput } from '../domain/plans.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { admittedTaskIds, listIdsInScope, readTokenScope } from '../../../shared/persistence/index.ts';
import { microseconds } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const PLAN_COLUMNS = {
  id: mutationPlans.id,
  workspaceId: mutationPlans.workspaceId,
  sessionId: mutationPlans.sessionId,
  sessionName: agentSessions.name,
  agentActorId: mutationPlans.agentActorId,
  kind: mutationPlans.kind,
  title: mutationPlans.title,
  operations: mutationPlans.operations,
  labels: mutationPlans.labels,
  hash: mutationPlans.hash,
  state: mutationPlans.state,
  createdAt: mutationPlans.createdAt,
  createdStamp: microseconds(mutationPlans.createdAt),
  expiresAt: mutationPlans.expiresAt,
  decidedByActorId: mutationPlans.decidedByActorId,
  decidedAt: mutationPlans.decidedAt,
  outcome: mutationPlans.outcome,
};

export const PlanRow = z.object({
  id: PlanId,
  workspaceId: z.string(),
  sessionId: AgentSessionId,
  sessionName: z.string(),
  agentActorId: ActorId,
  kind: PlanKind,
  title: z.string(),
  operations: z.array(PlanOperation).min(1),
  labels: PlanLabels,
  hash: z.string(),
  state: PlanState,
  createdAt: z.date(),
  createdStamp: z.string(),
  expiresAt: z.date(),
  decidedByActorId: ActorId.nullable(),
  decidedAt: z.date().nullable(),
  outcome: PlanOutcome.nullable(),
});
export type PlanRow = z.infer<typeof PlanRow>;

const LOCAL_ONLY_TARGET = sql<boolean>`exists (
  select 1
  from jsonb_array_elements(${mutationPlans.operations}) as op
  inner join tasks as target_task on target_task.workspace_id = ${mutationPlans.workspaceId} and target_task.item_id = (op ->> 'taskId')::uuid
  inner join lists as target_list on target_list.workspace_id = target_task.workspace_id and target_list.id = target_task.list_id
  inner join spaces as target_space on target_space.workspace_id = target_list.workspace_id and target_space.id = target_list.space_id
  where target_space.ai_policy = 'local_only'
) or exists (
  select 1
  from jsonb_array_elements(${mutationPlans.operations}) as op
  inner join lists as target_list on target_list.workspace_id = ${mutationPlans.workspaceId} and target_list.id = (op ->> 'toListId')::uuid
  inner join spaces as target_space on target_space.workspace_id = target_list.workspace_id and target_space.id = target_list.space_id
  where target_space.ai_policy = 'local_only'
)`;

function visiblePlans(ctx: ExecutionContext, kind: 'user' | 'agent'): SQL | undefined {
  const workspace = eq(mutationPlans.workspaceId, ctx.workspaceId);
  if (kind === 'user') return workspace;
  return and(workspace, eq(mutationPlans.agentActorId, ctx.actorId), sql`not ${LOCAL_ONLY_TARGET}`);
}

function selectPlans(tx: Transaction, condition: SQL | undefined) {
  return tx
    .select(PLAN_COLUMNS)
    .from(mutationPlans)
    .innerJoin(agentSessions, and(eq(agentSessions.workspaceId, mutationPlans.workspaceId), eq(agentSessions.id, mutationPlans.sessionId)))
    .where(condition);
}

export async function readPlanRow(tx: Transaction, workspaceId: WorkspaceId, planId: PlanId, lock: boolean): Promise<PlanRow | undefined> {
  const query = selectPlans(tx, and(eq(mutationPlans.workspaceId, workspaceId), eq(mutationPlans.id, planId)));
  const [row] = lock ? await query.for('update', { of: mutationPlans }) : await query;
  return row === undefined ? undefined : PlanRow.parse(row);
}

export function toPlanOutput(row: PlanRow, now: Date): PlanOutput {
  return PlanOutput.parse({
    id: row.id,
    title: row.title,
    kind: row.kind,
    session: { id: row.sessionId, name: row.sessionName },
    agentActorId: row.agentActorId,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    state: effectivePlanState(row.state, row.expiresAt, now),
    hash: row.hash,
    operations: row.operations,
    labels: row.labels,
    decidedByActorId: row.decidedByActorId,
    decidedAt: row.decidedAt === null ? null : row.decidedAt.toISOString(),
    outcome: row.outcome,
  });
}

async function assertPlanInReadScope(tx: Transaction, workspaceId: WorkspaceId, scope: ReadScope | null, row: PlanRow): Promise<void> {
  if (scope === null) return;
  const taskIds = [...new Set(row.operations.map((operation) => operation.taskId.toLowerCase()))];
  const destinations = [...new Set(row.operations.flatMap((operation) => (operation.kind === 'move' ? [operation.toListId.toLowerCase()] : [])))];
  const admitted = await admittedTaskIds(tx, workspaceId, scope, taskIds);
  const reached = destinations.length === 0 ? new Set<string>() : await listIdsInScope(tx, workspaceId, scope, destinations);
  const outside = taskIds.some((id) => !admitted.has(id)) || destinations.some((id) => !reached.has(id));
  if (outside) throw new DomainFailure(notFound('plan'));
}

export async function getPlan(db: Database, context: ExecutionContextInput, planId: string, now: Date = new Date()): Promise<PlanOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.planGet, spanAttributes(ctx, FEATURES.plans), async () => {
    const id = parseOrFail(PlanId, planId, ['planId']);
    return inTransaction(db, async (tx) => {
      const kind = await assertActorInWorkspace(tx, ctx);
      const scope = await readTokenScope(tx, ctx);
      const [found] = await selectPlans(tx, and(visiblePlans(ctx, kind), eq(mutationPlans.id, id)));
      if (found === undefined) throw new DomainFailure(notFound('plan'));
      const row = PlanRow.parse(found);
      await assertPlanInReadScope(tx, ctx.workspaceId, scope, row);
      return toPlanOutput(row, now);
    });
  });
}

function stateFilter(state: PlanState | null, now: Date): SQL | undefined {
  if (state === null) return undefined;
  if (state === 'pending') return and(eq(mutationPlans.state, 'pending'), gt(mutationPlans.expiresAt, now));
  if (state === 'expired') return or(eq(mutationPlans.state, 'expired'), and(eq(mutationPlans.state, 'pending'), lte(mutationPlans.expiresAt, now)));
  return eq(mutationPlans.state, state);
}

const Total = z.object({ total: z.int().min(0) });

export async function listPlans(db: Database, context: ExecutionContextInput, input: ListPlansInput, now: Date = new Date()): Promise<ListPlansOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.planList, spanAttributes(ctx, FEATURES.plans), async () => {
    const query = normalizeListPlansInput(input);
    return inTransaction(db, async (tx) => {
      const kind = await assertActorInWorkspace(tx, ctx);
      const visible = visiblePlans(ctx, kind);
      const [pending] = await tx
        .select({ total: count() })
        .from(mutationPlans)
        .where(and(visible, stateFilter('pending', now)));
      const after =
        query.after === null ? undefined : sql`(${mutationPlans.createdAt}, ${mutationPlans.id}) < (${query.after.c}::timestamptz, ${query.after.id}::uuid)`;
      const rows = (
        await selectPlans(tx, and(visible, stateFilter(query.state, now), after))
          .orderBy(desc(mutationPlans.createdAt), desc(mutationPlans.id))
          .limit(query.limit + 1)
      ).map((row) => PlanRow.parse(row));
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      const nextCursor =
        rows.length > query.limit && last !== undefined ? encodeCursor(query.queryHash, PlanCursorKey.parse({ c: last.createdStamp, id: last.id })) : null;
      return ListPlansOutput.parse({
        items: page.map((row) => toPlanOutput(row, now)),
        nextCursor,
        pendingCount: Total.parse(pending).total,
      });
    });
  });
}
