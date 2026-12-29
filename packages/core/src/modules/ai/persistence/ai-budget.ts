import {
  AiRelease,
  AiReservation,
  AiSettlement,
  AiUsageToday,
  conflict,
  notFound,
  type ExecutionContextInput,
  type ReleaseAiCallInput,
  type ReserveAiCallInput,
  type SettleAiCallInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { aiBudgets, aiUsage, spaces, users, workspaceMembers, type Database } from '@physalis/db';
import { ATTRIBUTES, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  AI_FALLBACK_TIME_ZONE,
  RESERVATION_EXPIRED,
  aiDayOf,
  aiResetsAt,
  policyAllows,
  chargedMicros,
  normalizeReleaseInput,
  normalizeReserveInput,
  normalizeSettleInput,
  refusalReason,
  reservationExpiresAt,
} from '../domain/ai-budget.ts';
import { parseContext, resolveTraceId } from '../../../shared/domain/index.ts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

type Outcome = 'reserved' | 'replayed' | 'ai_daily_limit' | 'ai_too_many_calls' | 'ai_policy_local_only' | 'settled' | 'released';

async function ownerTimeZone(tx: Transaction, workspaceId: WorkspaceId): Promise<string> {
  const [row] = await tx
    .select({ timeZone: users.timezone })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.role, 'owner')))
    .orderBy(asc(workspaceMembers.createdAt), asc(workspaceMembers.userId))
    .limit(1);
  return row?.timeZone ?? AI_FALLBACK_TIME_ZONE;
}

async function readScope(tx: Transaction, workspaceId: WorkspaceId, spaceIds: readonly string[]) {
  if (spaceIds.length === 0) return [];
  const rows = await tx
    .select({ spaceId: spaces.id, aiPolicy: spaces.aiPolicy })
    .from(spaces)
    .where(and(eq(spaces.workspaceId, workspaceId), inArray(spaces.id, [...spaceIds])));
  if (rows.length !== spaceIds.length) throw new DomainFailure(notFound('space'));
  return rows;
}

const UsageBase = {
  id: z.uuid(),
  provider: z.string(),
  day: z.string(),
  feature: z.string(),
  model: z.string(),
  reservedMicros: z.number(),
  expiresAt: z.date(),
};

const UsageRow = z.discriminatedUnion('state', [
  z.object({ ...UsageBase, state: z.literal('reserved'), costMicros: z.null() }),
  z.object({ ...UsageBase, state: z.literal('settled'), costMicros: z.number() }),
  z.object({ ...UsageBase, state: z.literal('released'), costMicros: z.null() }),
]);

async function readUsage(tx: Transaction, workspaceId: WorkspaceId, usageId: string, lock: boolean) {
  const query = tx
    .select({
      id: aiUsage.id,
      provider: aiUsage.provider,
      day: aiUsage.day,
      feature: aiUsage.feature,
      model: aiUsage.model,
      state: aiUsage.state,
      reservedMicros: aiUsage.reservedMicros,
      costMicros: aiUsage.costMicros,
      expiresAt: aiUsage.expiresAt,
    })
    .from(aiUsage)
    .where(and(eq(aiUsage.workspaceId, workspaceId), eq(aiUsage.id, usageId)));
  const [row] = await (lock ? query.for('update') : query);
  return row === undefined ? undefined : UsageRow.parse(row);
}

function reservationOf(row: z.infer<typeof UsageRow>): AiReservation {
  return AiReservation.parse({
    usageId: row.id,
    provider: row.provider,
    day: row.day,
    reservedMicros: row.reservedMicros,
    expiresAt: row.expiresAt.toISOString(),
  });
}

function budgetKey(workspaceId: WorkspaceId, provider: string, day: string) {
  return and(eq(aiBudgets.workspaceId, workspaceId), eq(aiBudgets.provider, provider), eq(aiBudgets.day, day));
}

async function reclaimExpired(tx: Transaction, workspaceId: WorkspaceId, provider: string, day: string, now: Date): Promise<number> {
  const expired = await tx
    .update(aiUsage)
    .set({ state: 'released', settledAt: now, errorCode: RESERVATION_EXPIRED })
    .where(
      and(
        eq(aiUsage.workspaceId, workspaceId),
        eq(aiUsage.provider, provider),
        eq(aiUsage.day, day),
        eq(aiUsage.state, 'reserved'),
        lte(aiUsage.expiresAt, now),
      ),
    )
    .returning({ reservedMicros: aiUsage.reservedMicros });
  if (expired.length === 0) return 0;
  const total = expired.reduce((sum, row) => sum + row.reservedMicros, 0);
  await tx
    .update(aiBudgets)
    .set({
      reservedMicros: sql`${aiBudgets.reservedMicros} - ${total}::bigint`,
      inFlight: sql`${aiBudgets.inFlight} - ${expired.length}::integer`,
      updatedAt: now,
    })
    .where(budgetKey(workspaceId, provider, day));
  return expired.length;
}

const Counters = z.object({
  limitMicros: z.number(),
  reservedMicros: z.number(),
  spentMicros: z.number(),
  inFlight: z.number(),
  maxInFlight: z.number(),
});

type ReserveOutcome =
  | { readonly kind: 'done'; readonly outcome: 'reserved' | 'replayed'; readonly reservation: AiReservation }
  | { readonly kind: 'refused'; readonly reason: 'ai_daily_limit' | 'ai_too_many_calls' | 'ai_policy_local_only' };

export async function reserveAiCall(
  db: Database,
  context: ExecutionContextInput,
  input: ReserveAiCallInput,
  now: Date,
): Promise<AiReservation> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.aiBudgetReserve, spanAttributes(ctx, FEATURES.ai), async (span) => {
    const request = normalizeReserveInput(input);
    span.setAttribute(ATTRIBUTES.aiProvider, request.provider);
    span.setAttribute(ATTRIBUTES.aiProviderKind, request.providerKind);
    const traceId = resolveTraceId(ctx.traceId, span.spanContext().traceId);
    const result = await inTransaction(db, async (tx): Promise<ReserveOutcome> => {
      await assertActorInWorkspace(tx, ctx);
      const scope = await readScope(tx, ctx.workspaceId, request.scopeSpaceIds);
      if (!policyAllows(request.providerKind, scope)) return { kind: 'refused', reason: 'ai_policy_local_only' };

      const day = aiDayOf(now, await ownerTimeZone(tx, ctx.workspaceId));
      await tx
        .insert(aiBudgets)
        .values({ workspaceId: ctx.workspaceId, provider: request.provider, day, limitMicros: request.limitMicros, maxInFlight: request.maxInFlight, updatedAt: now })
        .onConflictDoUpdate({
          target: [aiBudgets.workspaceId, aiBudgets.provider, aiBudgets.day],
          set: {
            limitMicros: sql`greatest(excluded.limit_micros, ${aiBudgets.reservedMicros} + ${aiBudgets.spentMicros})`,
            maxInFlight: sql`greatest(excluded.max_in_flight, ${aiBudgets.inFlight})`,
            updatedAt: now,
          },
        });

      const existing = await readUsage(tx, ctx.workspaceId, request.callId, false);
      if (existing !== undefined) {
        const same =
          existing.provider === request.provider &&
          existing.model === request.model &&
          existing.feature === request.feature &&
          existing.reservedMicros === request.estimateMicros;
        if (!same) throw new DomainFailure(conflict('idempotency'));
        return { kind: 'done', outcome: 'replayed', reservation: reservationOf(existing) };
      }

      await reclaimExpired(tx, ctx.workspaceId, request.provider, day, now);
      const debited = await tx
        .update(aiBudgets)
        .set({
          reservedMicros: sql`${aiBudgets.reservedMicros} + ${request.estimateMicros}::bigint`,
          inFlight: sql`${aiBudgets.inFlight} + 1`,
          calls: sql`${aiBudgets.calls} + 1`,
          updatedAt: now,
        })
        .where(
          and(
            budgetKey(ctx.workspaceId, request.provider, day),
            sql`${aiBudgets.reservedMicros} + ${aiBudgets.spentMicros} + ${request.estimateMicros}::bigint <= ${aiBudgets.limitMicros}`,
            sql`${aiBudgets.inFlight} < ${aiBudgets.maxInFlight}`,
          ),
        )
        .returning({ provider: aiBudgets.provider });
      if (debited.length === 0) {
        const [row] = await tx
          .select({
            limitMicros: aiBudgets.limitMicros,
            reservedMicros: aiBudgets.reservedMicros,
            spentMicros: aiBudgets.spentMicros,
            inFlight: aiBudgets.inFlight,
            maxInFlight: aiBudgets.maxInFlight,
          })
          .from(aiBudgets)
          .where(budgetKey(ctx.workspaceId, request.provider, day));
        return { kind: 'refused', reason: refusalReason(Counters.parse(row), request.estimateMicros) };
      }

      const expiresAt = reservationExpiresAt(now, request.expiresInSeconds);
      await tx.insert(aiUsage).values({
        id: request.callId,
        workspaceId: ctx.workspaceId,
        provider: request.provider,
        day,
        feature: request.feature,
        model: request.model,
        actorId: ctx.actorId,
        state: 'reserved',
        reservedMicros: request.estimateMicros,
        createdAt: now,
        expiresAt,
        traceId,
      });
      return {
        kind: 'done',
        outcome: 'reserved',
        reservation: AiReservation.parse({ usageId: request.callId, provider: request.provider, day, reservedMicros: request.estimateMicros, expiresAt: expiresAt.toISOString() }),
      };
    });
    const outcome: Outcome = result.kind === 'done' ? result.outcome : result.reason;
    span.setAttribute(ATTRIBUTES.aiOutcome, outcome);
    if (result.kind === 'refused') throw new DomainFailure(conflict(result.reason));
    return result.reservation;
  });
}

async function lockBudget(tx: Transaction, workspaceId: WorkspaceId, provider: string, day: string): Promise<void> {
  await tx.select({ provider: aiBudgets.provider }).from(aiBudgets).where(budgetKey(workspaceId, provider, day)).for('update');
}

async function closeReservation<Request, T>(
  db: Database,
  context: ExecutionContextInput,
  usageId: unknown,
  name: typeof SPAN_NAMES.aiBudgetSettle | typeof SPAN_NAMES.aiBudgetRelease,
  normalize: () => Request,
  close: (tx: Transaction, usage: z.infer<typeof UsageRow>, request: Request, outcome: (value: Outcome) => void) => Promise<T>,
): Promise<T> {
  const ctx = parseContext(context);
  return withSpan(name, spanAttributes(ctx, FEATURES.ai), async (span) => {
    const request = normalize();
    const id = parseOrFail(z.uuid(), usageId, ['usageId']);
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const peeked = await readUsage(tx, ctx.workspaceId, id, false);
      if (peeked === undefined) throw new DomainFailure(notFound('ai_call'));
      span.setAttribute(ATTRIBUTES.aiProvider, peeked.provider);
      await lockBudget(tx, ctx.workspaceId, peeked.provider, peeked.day);
      const usage = UsageRow.parse(await readUsage(tx, ctx.workspaceId, id, true));
      return close(tx, usage, request, (value) => span.setAttribute(ATTRIBUTES.aiOutcome, value));
    });
  });
}

async function returnReservation(tx: Transaction, workspaceId: WorkspaceId, usage: z.infer<typeof UsageRow>, spent: number, now: Date): Promise<void> {
  await tx
    .update(aiBudgets)
    .set({
      reservedMicros: sql`${aiBudgets.reservedMicros} - ${usage.reservedMicros}::bigint`,
      spentMicros: sql`${aiBudgets.spentMicros} + ${spent}::bigint`,
      inFlight: sql`${aiBudgets.inFlight} - 1`,
      updatedAt: now,
    })
    .where(budgetKey(workspaceId, usage.provider, usage.day));
}

export function settleAiCall(
  db: Database,
  context: ExecutionContextInput,
  usageId: string,
  input: SettleAiCallInput,
  now: Date,
): Promise<AiSettlement> {
  const ctx = parseContext(context);
  return closeReservation(db, context, usageId, SPAN_NAMES.aiBudgetSettle, () => normalizeSettleInput(input), async (tx, usage, settle, outcome) => {
    if (usage.state === 'released') throw new DomainFailure(conflict('ai_reservation_released'));
    if (usage.state === 'settled') {
      outcome('replayed');
      return AiSettlement.parse({ usageId: usage.id, state: 'settled', chargedMicros: chargedMicros(usage.costMicros, usage.reservedMicros) });
    }
    const charged = chargedMicros(settle.costMicros, usage.reservedMicros);
    await tx
      .update(aiUsage)
      .set({ state: 'settled', costMicros: settle.costMicros, inputTokens: settle.inputTokens, outputTokens: settle.outputTokens, settledAt: now })
      .where(and(eq(aiUsage.workspaceId, ctx.workspaceId), eq(aiUsage.id, usage.id)));
    await returnReservation(tx, ctx.workspaceId, usage, charged, now);
    outcome('settled');
    return AiSettlement.parse({ usageId: usage.id, state: 'settled', chargedMicros: charged });
  });
}

export function releaseAiCall(
  db: Database,
  context: ExecutionContextInput,
  usageId: string,
  input: ReleaseAiCallInput,
  now: Date,
): Promise<AiRelease> {
  const ctx = parseContext(context);
  return closeReservation(db, context, usageId, SPAN_NAMES.aiBudgetRelease, () => normalizeReleaseInput(input), async (tx, usage, release, outcome) => {
    if (usage.state !== 'reserved') return AiRelease.parse({ usageId: usage.id, state: usage.state });
    await tx
      .update(aiUsage)
      .set({ state: 'released', errorCode: release.errorCode, settledAt: now })
      .where(and(eq(aiUsage.workspaceId, ctx.workspaceId), eq(aiUsage.id, usage.id)));
    await returnReservation(tx, ctx.workspaceId, usage, 0, now);
    outcome('released');
    return AiRelease.parse({ usageId: usage.id, state: 'released' });
  });
}

export async function getAiUsage(db: Database, context: ExecutionContextInput, options: { readonly now: Date }): Promise<AiUsageToday> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.aiUsageRead, spanAttributes(ctx, FEATURES.ai), async (span) =>
    inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const timeZone = await ownerTimeZone(tx, ctx.workspaceId);
      const day = aiDayOf(options.now, timeZone);
      const rows = await tx
        .select({
          provider: aiBudgets.provider,
          day: aiBudgets.day,
          limitMicros: aiBudgets.limitMicros,
          spentMicros: aiBudgets.spentMicros,
          reservedMicros: aiBudgets.reservedMicros,
          calls: aiBudgets.calls,
          inFlight: aiBudgets.inFlight,
          maxInFlight: aiBudgets.maxInFlight,
        })
        .from(aiBudgets)
        .where(and(eq(aiBudgets.workspaceId, ctx.workspaceId), eq(aiBudgets.day, day)))
        .orderBy(asc(aiBudgets.provider));
      span.setAttribute(ATTRIBUTES.aiResultCount, rows.length);
      return AiUsageToday.parse({ day, resetsAt: aiResetsAt(options.now, timeZone).toISOString(), budgets: rows });
    }),
  );
}
