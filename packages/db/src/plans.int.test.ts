import { createContentScope, createMutationPlan, expectPostgresRefusal, openTestDb, PG_ERROR, type ContentScope, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let testDb: TestDb;
let scope: ContentScope;

beforeAll(async () => {
  testDb = await openTestDb();
  scope = await createContentScope(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

const check = PG_ERROR.checkViolation;

function plan(overrides: Partial<Parameters<typeof createMutationPlan>[1]> = {}) {
  return createMutationPlan(testDb.db, {
    workspaceId: scope.workspaceId,
    agentActorId: scope.agentId,
    sessionId: scope.sessionId,
    ...overrides,
  });
}

const refused = (overrides: Partial<Parameters<typeof createMutationPlan>[1]>, constraint: string) =>
  expectPostgresRefusal(plan(overrides), { code: check, constraint });

describe('[db:plan-hash] hash and operations', () => {
  it('[db:plan-hash] a hash that is not 64-character lowercase hex is refused', async () => {
    const valid = 'ab12'.repeat(16);
    for (const hash of ['xyz', '', valid.slice(1), `${valid}0`, valid.toUpperCase(), `g${valid.slice(1)}`]) {
      await refused({ hash }, 'mutation_plans_hash_check');
    }
    await expect(plan({ hash: valid })).resolves.toMatchObject({ plan: { hash: valid, state: 'pending' } });
  });

  it('[db:plan-hash] empty operations, more than 100, or operations that are not a list are refused; 1 and 100 get in', async () => {
    const operations = (total: number) => Array.from({ length: total }, (_, index) => ({ type: 'archive_task', index }));
    await refused({ operations: [] }, 'mutation_plans_operations_check');
    await refused({ operations: operations(101) }, 'mutation_plans_operations_check');
    await refused({ operations: {} }, 'mutation_plans_operations_check');
    await refused({ operations: 'archive' }, 'mutation_plans_operations_check');
    await refused({ labels: [] }, 'mutation_plans_labels_check');
    await expect(plan({ operations: operations(1) })).resolves.toBeDefined();
    await expect(plan({ operations: operations(100) })).resolves.toBeDefined();
    await refused({ title: '' }, 'mutation_plans_title_check');
  });
});

describe('[db:plan-validity] validity', () => {
  it('[db:plan-validity] a validity of more than 15 minutes is refused, and so is one before the creation', async () => {
    const createdAt = new Date('2026-11-12T10:00:00Z');
    const at = (minutes: number) => new Date(createdAt.getTime() + minutes * 60_000);

    await refused({ createdAt, expiresAt: new Date(at(15).getTime() + 1000) }, 'mutation_plans_expiry_check');
    await refused({ createdAt, expiresAt: at(16) }, 'mutation_plans_expiry_check');
    await refused({ createdAt, expiresAt: at(-1) }, 'mutation_plans_expiry_check');
    await refused({ createdAt, expiresAt: createdAt }, 'mutation_plans_expiry_check');

    await expect(plan({ createdAt, expiresAt: at(15) })).resolves.toBeDefined();
    await expect(plan({ createdAt, expiresAt: new Date(createdAt.getTime() + 1) })).resolves.toBeDefined();
  });
});

describe('[db:plan-state] state and decision', () => {
  const decidedAt = new Date();
  const state = (overrides: Partial<Parameters<typeof createMutationPlan>[1]>) => refused(overrides, 'mutation_plans_state_check');

  it('[db:plan-state] a state inconsistent with the decision is refused', async () => {
    const decidedByActorId = scope.actorId;
    await state({ state: 'pending', decidedAt });
    for (const status of ['applied', 'rejected', 'expired', 'conflict', 'failed'] as const) {
      await state({ state: status });
    }
    for (const status of ['applied', 'rejected', 'expired', 'conflict', 'failed'] as const) {
      await state({ state: status, decidedAt, outcome: {} });
    }
    for (const status of ['applied', 'conflict', 'failed'] as const) {
      await state({ state: status, decidedAt, decidedByActorId });
    }
    await refused({ state: 'applied', decidedAt, decidedByActorId, outcome: [] }, 'mutation_plans_outcome_check');
  });

  it('[db:plan-state] each state consistent with the decision gets in', async () => {
    const decidedByActorId = scope.actorId;
    await expect(plan({ state: 'pending' })).resolves.toBeDefined();
    for (const status of ['rejected', 'expired'] as const) {
      await expect(plan({ state: status, decidedAt, decidedByActorId })).resolves.toMatchObject({ plan: { state: status } });
    }
    for (const status of ['applied', 'conflict', 'failed'] as const) {
      await expect(
        plan({ state: status, decidedAt, decidedByActorId, outcome: { applied: 1, reason: 'text' } }),
      ).resolves.toMatchObject({ plan: { state: status } });
    }
  });

  it('[db:tight-plan-state] the database refuses what the core never writes: pending with a decider or an outcome, expired and refused with an outcome, expired without a decider, and applied without a decider', async () => {
    const decidedByActorId = scope.actorId;
    await state({ state: 'pending', decidedByActorId });
    await state({ state: 'pending', outcome: {} });
    await state({ state: 'pending', decidedAt, decidedByActorId, outcome: {} });
    await state({ state: 'expired', decidedAt, decidedByActorId, outcome: {} });
    await state({ state: 'rejected', decidedAt, decidedByActorId, outcome: {} });
    await state({ state: 'expired', decidedAt });
    await state({ state: 'applied', decidedAt, outcome: {} });
  });

  it('[db:tight-plan-state] the six consistent combinations of the table get in, one per state', async () => {
    const decidedByActorId = scope.actorId;
    const rows = [
      { state: 'pending' },
      { state: 'rejected', decidedAt, decidedByActorId },
      { state: 'expired', decidedAt, decidedByActorId },
      { state: 'applied', decidedAt, decidedByActorId, outcome: { kind: 'applied' } },
      { state: 'conflict', decidedAt, decidedByActorId, outcome: { kind: 'conflict' } },
      { state: 'failed', decidedAt, decidedByActorId, outcome: { kind: 'failed' } },
    ] as const;
    for (const row of rows) await expect(plan(row)).resolves.toMatchObject({ plan: { state: row.state } });
  });
});
