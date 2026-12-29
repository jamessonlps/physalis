import {
  createAiBudget,
  createBrainChatScope,
  createWorkspace,
  expectPostgresRefusal,
  insertAiUsageRow,
  openTestDb,
  PG_ERROR,
  type BrainChatScope,
  type TestDb,
} from '@physalis/testing';
import { randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aiBudgets, aiUsage } from './schema/index.ts';

let testDb: TestDb;
let scope: BrainChatScope;

beforeAll(async () => {
  testDb = await openTestDb({ max: 24 });
  scope = await createBrainChatScope(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

const db = () => testDb.db;
const { checkViolation, uniqueViolation, foreignKeyViolation } = PG_ERROR;
const DAY_MS = 86_400_000;

const newBudget = (overrides: Partial<Parameters<typeof createAiBudget>[1]> = {}) =>
  createAiBudget(db(), { workspaceId: scope.workspaceId, ...overrides });

describe('AI budget', () => {
  it('[db:ai-usage-per-day] one row per (workspace, provider, day); anything above the ceiling, the in-flight maximum or zero is refused; releasing the reservation and settling the spend within the ceiling is allowed', async () => {
    const budget = await newBudget();
    expect(budget).toMatchObject({ reservedMicros: 0, spentMicros: 0, inFlight: 0, calls: 0 });

    await expectPostgresRefusal(newBudget({ provider: budget.provider, day: budget.day }), { code: uniqueViolation, constraint: 'ai_budgets_pk' });
    const nextDay = new Date(Date.parse(budget.day) + 400 * DAY_MS).toISOString().slice(0, 10);
    await expect(newBudget({ provider: budget.provider, day: nextDay })).resolves.toBeDefined();
    await expect(newBudget({ provider: 'other', day: budget.day })).resolves.toBeDefined();
    const other = await createWorkspace(db());
    await expect(createAiBudget(db(), { workspaceId: other.id, provider: budget.provider, day: budget.day })).resolves.toBeDefined();

    await expectPostgresRefusal(newBudget({ limitMicros: 100, reservedMicros: 60, spentMicros: 50 }), { code: checkViolation, constraint: 'ai_budgets_amounts_check' });
    await expect(newBudget({ limitMicros: 100, reservedMicros: 60, spentMicros: 40 })).resolves.toBeDefined();
    await expectPostgresRefusal(newBudget({ maxInFlight: 5, inFlight: 6 }), { code: checkViolation, constraint: 'ai_budgets_in_flight_check' });
    await expectPostgresRefusal(newBudget({ maxInFlight: 5, inFlight: -1 }), { code: checkViolation, constraint: 'ai_budgets_in_flight_check' });
    await expectPostgresRefusal(newBudget({ maxInFlight: 0 }), { code: checkViolation, constraint: 'ai_budgets_max_in_flight_check' });
    for (const negative of [{ reservedMicros: -1 }, { spentMicros: -1 }, { calls: -1 }]) {
      await expectPostgresRefusal(newBudget(negative), { code: checkViolation, constraint: 'ai_budgets_values_check' });
    }
    await expectPostgresRefusal(newBudget({ provider: 'Uppercase provider' }), { code: checkViolation, constraint: 'ai_budgets_provider_check' });

    const key = and(eq(aiBudgets.workspaceId, budget.workspaceId), eq(aiBudgets.provider, budget.provider), eq(aiBudgets.day, budget.day));
    await db().update(aiBudgets).set({ reservedMicros: 400_000, inFlight: 1 }).where(key);
    await db().update(aiBudgets).set({ reservedMicros: 0, inFlight: 0 }).where(key);
    await db().update(aiBudgets).set({ reservedMicros: 0, spentMicros: 350_000, inFlight: 0, calls: 1 }).where(key);
    const [afterSettle] = await db().select().from(aiBudgets).where(key);
    expect(afterSettle).toMatchObject({ reservedMicros: 0, spentMicros: 350_000, inFlight: 0, calls: 1, limitMicros: 1_000_000 });
    await db().update(aiBudgets).set({ reservedMicros: 650_000 }).where(key);
    await expectPostgresRefusal(db().update(aiBudgets).set({ reservedMicros: 650_001 }).where(key), {
      code: checkViolation,
      constraint: 'ai_budgets_amounts_check',
    });
  });

  it('[db:ai-usage-concurrent-reservation] twenty conditional UPDATEs on separate connections against a limit that fits ten leave exactly ten winners, and the in-flight call lock holds too', async () => {
    const ESTIMATE = 100;
    const contenders = 20;
    const reserve = (budget: { workspaceId: string; provider: string; day: string }) =>
      testDb.pool.query(
        `UPDATE ai_budgets SET reserved_micros = reserved_micros + $4, in_flight = in_flight + 1, updated_at = now()
         WHERE workspace_id = $1 AND provider = $2 AND day = $3
           AND reserved_micros + spent_micros + $4 <= limit_micros AND in_flight < max_in_flight
         RETURNING reserved_micros, in_flight`,
        [budget.workspaceId, budget.provider, budget.day, ESTIMATE],
      );

    for (const { label, limit, maxInFlight, winners } of [
      { label: 'value limit', limit: 10 * ESTIMATE, maxInFlight: 50, winners: 10 },
      { label: 'limit in flight', limit: 100 * ESTIMATE, maxInFlight: 3, winners: 3 },
    ]) {
      const budget = await newBudget({ limitMicros: limit, maxInFlight });
      const poll = { running: true };
      const observations: { reserved_micros: string; spent_micros: string; limit_micros: string; in_flight: number; max_in_flight: number }[] = [];
      const observer = (async () => {
        while (poll.running) {
          const seen = await testDb.pool.query<(typeof observations)[number]>(
            'SELECT reserved_micros, spent_micros, limit_micros, in_flight, max_in_flight FROM ai_budgets WHERE workspace_id = $1 AND provider = $2 AND day = $3',
            [budget.workspaceId, budget.provider, budget.day],
          );
          observations.push(...seen.rows);
        }
      })();

      const results = await Promise.all(Array.from({ length: contenders }, () => reserve(budget)));
      poll.running = false;
      await observer;

      expect(results.filter((result) => result.rowCount === 1), label).toHaveLength(winners);
      expect(observations.length, label).toBeGreaterThan(0);
      for (const seen of observations) {
        expect(Number(seen.reserved_micros) + Number(seen.spent_micros), label).toBeLessThanOrEqual(Number(seen.limit_micros));
        expect(seen.in_flight, label).toBeLessThanOrEqual(seen.max_in_flight);
      }
      const [final] = await db().select().from(aiBudgets).where(and(eq(aiBudgets.workspaceId, budget.workspaceId), eq(aiBudgets.day, budget.day), eq(aiBudgets.provider, budget.provider)));
      expect(final, label).toMatchObject({ reservedMicros: winners * ESTIMATE, inFlight: winners });
    }
  });
});

describe('AI call ledger', () => {
  const usage = async (budget: { provider: string; day: string }, overrides: Partial<Parameters<typeof insertAiUsageRow>[1]> = {}) =>
    insertAiUsageRow(db(), { workspaceId: scope.workspaceId, provider: budget.provider, day: budget.day, ...overrides });

  it('[db:ai-usage-state] an inconsistent state with settled_at, cost or tokens is refused; so is a day without a budget, a deadline before creation, a negative cost, and an error on a reservation', async () => {
    const budget = await newBudget();
    const settledAt = new Date();
    const state = { code: checkViolation, constraint: 'ai_usage_state_check' };

    await expect(usage(budget)).resolves.toMatchObject({ state: 'reserved', settledAt: null, costMicros: null });
    for (const extra of [{ settledAt }, { costMicros: 10 }, { inputTokens: 1 }, { outputTokens: 1 }, { errorCode: 'provider_error' }]) {
      await expectPostgresRefusal(usage(budget, extra), state);
    }
    await expectPostgresRefusal(usage(budget, { state: 'settled', costMicros: 10 }), state);
    await expectPostgresRefusal(usage(budget, { state: 'settled', settledAt }), state);
    await expect(usage(budget, { state: 'settled', settledAt, costMicros: 10, inputTokens: 5, outputTokens: 7 })).resolves.toMatchObject({
      state: 'settled',
      costMicros: 10,
    });
    await expectPostgresRefusal(usage(budget, { state: 'released' }), state);
    await expectPostgresRefusal(usage(budget, { state: 'released', settledAt, costMicros: 10 }), state);
    await expect(usage(budget, { state: 'released', settledAt, errorCode: 'provider_error' })).resolves.toMatchObject({ state: 'released' });

    const noBudgetDay = new Date(Date.parse(budget.day) - 400 * DAY_MS).toISOString().slice(0, 10);
    await expectPostgresRefusal(usage({ provider: budget.provider, day: noBudgetDay }), { code: foreignKeyViolation, constraint: 'ai_usage_budget_fk' });
    await expectPostgresRefusal(usage(budget, { expiresAt: new Date(Date.now() - 60_000) }), { code: checkViolation, constraint: 'ai_usage_expiry_check' });
    await expectPostgresRefusal(usage(budget, { state: 'settled', settledAt, costMicros: -1 }), { code: checkViolation, constraint: 'ai_usage_amounts_check' });
    await expectPostgresRefusal(usage(budget, { state: 'settled', settledAt, costMicros: 1, inputTokens: -1 }), {
      code: checkViolation,
      constraint: 'ai_usage_amounts_check',
    });
    await expectPostgresRefusal(usage(budget, { reservedMicros: -1 }), { code: checkViolation, constraint: 'ai_usage_amounts_check' });
    await expectPostgresRefusal(usage(budget, { state: 'released', settledAt, errorCode: 'Error With Uppercase' }), {
      code: checkViolation,
      constraint: 'ai_usage_error_code_check',
    });
    await expectPostgresRefusal(usage(budget, { traceId: 'not hex' }), { code: checkViolation, constraint: 'ai_usage_trace_check' });
    await expectPostgresRefusal(usage(budget, { feature: 'Chat' }), { code: checkViolation, constraint: 'ai_usage_feature_check' });
    await expectPostgresRefusal(usage(budget, { model: ' model' }), { code: checkViolation, constraint: 'ai_usage_model_check' });

    const reserved = await usage(budget, { traceId: randomBytes(16).toString('hex') });
    await expectPostgresRefusal(db().update(aiUsage).set({ state: 'settled' }).where(eq(aiUsage.id, reserved.id)), state);
    await db().update(aiUsage).set({ state: 'settled', settledAt, costMicros: 42 }).where(eq(aiUsage.id, reserved.id));
    const [settled] = await db().select().from(aiUsage).where(eq(aiUsage.id, reserved.id));
    expect(settled).toMatchObject({ state: 'settled', costMicros: 42 });
  });
});
