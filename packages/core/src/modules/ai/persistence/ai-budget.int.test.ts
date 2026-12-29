import type { ReserveAiCallInput } from '@physalis/contracts';
import { aiBudgets, aiUsage, users, workspaceMembers } from '@physalis/db';
import { createAgentActor, createCoreFixture, createSpace, createWorkspace, domainErrorOf, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { and, asc, count, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 30 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'AI budget workspace');
});

const NOW = new Date('2026-11-17T15:00:00.000Z');
const DAY = '2026-11-17';

function reserveInput(overrides: Partial<ReserveAiCallInput> = {}): ReserveAiCallInput {
  return {
    callId: randomUUID(),
    provider: 'anthropic',
    providerKind: 'cloud',
    model: 'test-model',
    feature: 'chat',
    estimateMicros: 100,
    scopeSpaceIds: [],
    limitMicros: 1_000,
    maxInFlight: 20,
    expiresInSeconds: 120,
    ...overrides,
  };
}

const settleInput = (costMicros: number) => ({ costMicros, inputTokens: 10, outputTokens: 20 });

async function budgetOf(workspaceId = fx.workspaceId, provider = 'anthropic', day = DAY) {
  const [row] = await testDb.db
    .select()
    .from(aiBudgets)
    .where(and(eq(aiBudgets.workspaceId, workspaceId), eq(aiBudgets.provider, provider), eq(aiBudgets.day, day)));
  return row;
}

async function usageOf(id: string, workspaceId = fx.workspaceId) {
  const [row] = await testDb.db.select().from(aiUsage).where(and(eq(aiUsage.workspaceId, workspaceId), eq(aiUsage.id, id)));
  return row;
}

async function countRows(table: typeof aiUsage | typeof aiBudgets, workspaceId = fx.workspaceId): Promise<number> {
  const [row] = await testDb.db.select({ total: count() }).from(table).where(eq(table.workspaceId, workspaceId));
  return row?.total ?? Number.NaN;
}

describe('AI budget reservation', () => {
  it('[ai:concurrent-reservation-cap] exactly the calls that fit under the ceiling win, and nobody sees more reserved spend above it', async () => {
    const attempts = Array.from({ length: 10 }, () => reserveInput({ estimateMicros: 300, limitMicros: 1_000 }));
    const observation = { watching: true };
    const peaks: number[] = [];
    const observer = (async () => {
      while (observation.watching) {
        const row = await budgetOf();
        if (row !== undefined) peaks.push(row.reservedMicros + row.spentMicros);
      }
    })();

    const results = await Promise.allSettled(attempts.map((input) => core.reserveAiCall(fx.ctx, input, NOW)));
    observation.watching = false;
    await observer;

    const won = results.filter((result) => result.status === 'fulfilled');
    const refused = results.filter((result) => result.status === 'rejected');
    expect(won).toHaveLength(3);
    expect(refused).toHaveLength(7);
    for (const result of refused) {
      expect(result.reason).toMatchObject({ error: { kind: 'conflict', reason: 'ai_daily_limit' } });
    }
    expect(Math.max(0, ...peaks)).toBeLessThanOrEqual(1_000);
    const row = await budgetOf();
    expect(row).toMatchObject({ limitMicros: 1_000, reservedMicros: 900, spentMicros: 0, inFlight: 3, calls: 3 });
    expect(await countRows(aiUsage)).toBe(3);
  });

  it('[ai:reservation-call-limit] with `maxInFlight` 3, exactly 3 win; when one is released, the next one passes', async () => {
    const attempts = Array.from({ length: 6 }, () => reserveInput({ estimateMicros: 1, maxInFlight: 3 }));
    const results = await Promise.allSettled(attempts.map((input) => core.reserveAiCall(fx.ctx, input, NOW)));

    const won = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
    expect(won).toHaveLength(3);
    for (const result of results.filter((entry) => entry.status === 'rejected')) {
      expect(result.reason).toMatchObject({ error: { kind: 'conflict', reason: 'ai_too_many_calls' } });
    }
    expect((await budgetOf())?.inFlight).toBe(3);

    const first = won[0];
    if (first === undefined) throw new Error('no reservation');
    await core.releaseAiCall(fx.ctx, first.usageId, { errorCode: 'timeout' }, NOW);
    expect((await budgetOf())?.inFlight).toBe(2);
    await expect(core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 1, maxInFlight: 3 }), NOW)).resolves.toMatchObject({ provider: 'anthropic', day: DAY });
    expect(await domainErrorOf(core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 1, maxInFlight: 3 }), NOW))).toEqual({ kind: 'conflict', reason: 'ai_too_many_calls' });
  });

  it('[ai:reservation-call-limit] the spend limit wins over the calls limit when both are exceeded, and the new environment ceiling applies right away', async () => {
    await core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 400, limitMicros: 500, maxInFlight: 1 }), NOW);
    expect(await domainErrorOf(core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 400, limitMicros: 500, maxInFlight: 1 }), NOW))).toEqual({ kind: 'conflict', reason: 'ai_daily_limit' });
    expect(await domainErrorOf(core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 10, limitMicros: 500, maxInFlight: 1 }), NOW))).toEqual({ kind: 'conflict', reason: 'ai_too_many_calls' });
    await core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 400, limitMicros: 2_000, maxInFlight: 5 }), NOW);
    expect(await budgetOf()).toMatchObject({ limitMicros: 2_000, maxInFlight: 5, reservedMicros: 800, inFlight: 2 });
    await expect(core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 0, limitMicros: 100, maxInFlight: 1 }), NOW)).rejects.toMatchObject({ error: { kind: 'conflict' } });
    expect(await budgetOf()).toMatchObject({ limitMicros: 800, maxInFlight: 2 });
  });

  it('[ai:repeated-reservation-no-debit] the same `callId` returns the same reservation, sequentially or together, and charges only once', async () => {
    const input = reserveInput({ estimateMicros: 250 });
    const first = await core.reserveAiCall(fx.ctx, input, NOW);
    const again = await core.reserveAiCall(fx.ctx, input, new Date(NOW.getTime() + 5_000));
    expect(again).toEqual(first);

    const together = reserveInput({ estimateMicros: 250 });
    const pair = await Promise.all([core.reserveAiCall(fx.ctx, together, NOW), core.reserveAiCall(fx.ctx, together, NOW), core.reserveAiCall(fx.ctx, together, NOW)]);
    expect(pair[1]).toEqual(pair[0]);
    expect(pair[2]).toEqual(pair[0]);

    expect(await budgetOf()).toMatchObject({ reservedMicros: 500, inFlight: 2, calls: 2 });
    expect(await countRows(aiUsage)).toBe(2);
    expect(first).toMatchObject({ usageId: input.callId, provider: 'anthropic', day: DAY, reservedMicros: 250, expiresAt: new Date(NOW.getTime() + 120_000).toISOString() });
    expect(await domainErrorOf(core.reserveAiCall(fx.ctx, { ...input, estimateMicros: 999 }, NOW))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect(await budgetOf()).toMatchObject({ reservedMicros: 500, inFlight: 2 });
  });

  it('[ai:repeated-reservation-no-debit] a request outside the contract is validation, writing nothing', async () => {
    const error = await domainErrorOf(core.reserveAiCall(fx.ctx, { ...reserveInput(), estimateMicros: -5 }, NOW));
    expect(error).toEqual({ kind: 'validation', issues: [{ path: ['estimateMicros'], code: 'too_small' }] });
    expect(await countRows(aiBudgets)).toBe(0);
    expect(await countRows(aiUsage)).toBe(0);
    expect(await domainErrorOf(core.reserveAiCall({ workspaceId: fx.workspaceId, actorId: randomUUID() }, reserveInput(), NOW))).toEqual({ kind: 'forbidden' });
  });
});

describe('settlement and release', () => {
  it('[ai:settle-and-release] the settlement adds the cost, returns the reservation and takes the call out of flight; repeating changes nothing', async () => {
    const reservation = await core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 500 }), NOW);
    const settlement = await core.settleAiCall(fx.ctx, reservation.usageId, settleInput(320), NOW);
    expect(settlement).toEqual({ usageId: reservation.usageId, state: 'settled', chargedMicros: 320 });
    expect(await budgetOf()).toMatchObject({ reservedMicros: 0, spentMicros: 320, inFlight: 0, calls: 1 });
    expect(await usageOf(reservation.usageId)).toMatchObject({ state: 'settled', costMicros: 320, inputTokens: 10, outputTokens: 20, errorCode: null });

    const before = await budgetOf();
    const repeated = await core.settleAiCall(fx.ctx, reservation.usageId, settleInput(999), new Date(NOW.getTime() + 1_000));
    expect(repeated).toEqual(settlement);
    expect(await budgetOf()).toEqual(before);
    expect(await usageOf(reservation.usageId)).toMatchObject({ costMicros: 320 });
  });

  it('[ai:settle-and-release] the settlement adds at most what was reserved, but the usage keeps the reported cost', async () => {
    const reservation = await core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 200 }), NOW);
    const settlement = await core.settleAiCall(fx.ctx, reservation.usageId, settleInput(750), NOW);
    expect(settlement.chargedMicros).toBe(200);
    expect(await budgetOf()).toMatchObject({ reservedMicros: 0, spentMicros: 200 });
    expect(await usageOf(reservation.usageId)).toMatchObject({ costMicros: 750 });
  });

  it('[ai:settle-and-release] releasing spends nothing, returns the reservation and keeps the code; repeating, or releasing one that is already settled, changes nothing', async () => {
    const reservation = await core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 400 }), NOW);
    expect(await core.releaseAiCall(fx.ctx, reservation.usageId, { errorCode: 'provider_unavailable' }, NOW)).toEqual({ usageId: reservation.usageId, state: 'released' });
    expect(await budgetOf()).toMatchObject({ reservedMicros: 0, spentMicros: 0, inFlight: 0 });
    expect(await usageOf(reservation.usageId)).toMatchObject({ state: 'released', costMicros: null, errorCode: 'provider_unavailable' });
    const before = await budgetOf();
    expect(await core.releaseAiCall(fx.ctx, reservation.usageId, { errorCode: 'timeout' }, NOW)).toEqual({ usageId: reservation.usageId, state: 'released' });
    expect(await budgetOf()).toEqual(before);
    expect(await usageOf(reservation.usageId)).toMatchObject({ errorCode: 'provider_unavailable' });

    const settled = await core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 100 }), NOW);
    await core.settleAiCall(fx.ctx, settled.usageId, settleInput(60), NOW);
    expect(await core.releaseAiCall(fx.ctx, settled.usageId, { errorCode: 'timeout' }, NOW)).toEqual({ usageId: settled.usageId, state: 'settled' });
    expect(await budgetOf()).toMatchObject({ reservedMicros: 0, spentMicros: 60, inFlight: 0 });
  });

  it('[ai:settle-and-release] settling a reservation that was already reclaimed or released is a conflict, spending nothing', async () => {
    const orphan = await core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 100, expiresInSeconds: 30 }), NOW);
    await core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 100 }), new Date(NOW.getTime() + 60_000));
    expect(await usageOf(orphan.usageId)).toMatchObject({ state: 'released', errorCode: 'reservation_expired' });
    const before = await budgetOf();
    expect(await domainErrorOf(core.settleAiCall(fx.ctx, orphan.usageId, settleInput(50), NOW))).toEqual({ kind: 'conflict', reason: 'ai_reservation_released' });
    expect(await budgetOf()).toEqual(before);

    const released = await core.reserveAiCall(fx.ctx, reserveInput(), NOW);
    await core.releaseAiCall(fx.ctx, released.usageId, { errorCode: 'aborted' }, NOW);
    expect(await domainErrorOf(core.settleAiCall(fx.ctx, released.usageId, settleInput(1), NOW))).toEqual({ kind: 'conflict', reason: 'ai_reservation_released' });
  });

  it('[ai:settle-and-release] a usage that does not exist is not_found, and an id outside the format is validation', async () => {
    expect(await domainErrorOf(core.settleAiCall(fx.ctx, randomUUID(), settleInput(1), NOW))).toEqual({ kind: 'not_found', resource: 'ai_call' });
    expect(await domainErrorOf(core.releaseAiCall(fx.ctx, randomUUID(), { errorCode: 'timeout' }, NOW))).toEqual({ kind: 'not_found', resource: 'ai_call' });
    expect(await domainErrorOf(core.settleAiCall(fx.ctx, 'not-a-uuid', settleInput(1), NOW))).toEqual({ kind: 'validation', issues: [{ path: ['usageId'], code: 'invalid_format' }] });
  });

  it('[ai:settle-and-release] a settlement or release request outside the contract is validation, before looking up the usage', async () => {
    const reservation = await core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 100 }), NOW);
    expect(await domainErrorOf(core.settleAiCall(fx.ctx, reservation.usageId, { ...settleInput(1), costMicros: -1 }, NOW))).toEqual({ kind: 'validation', issues: [{ path: ['costMicros'], code: 'too_small' }] });
    expect(await domainErrorOf(core.releaseAiCall(fx.ctx, randomUUID(), { errorCode: 'Broke: sk-123' }, NOW))).toMatchObject({ kind: 'validation', issues: [{ path: ['errorCode'] }] });
    expect(await usageOf(reservation.usageId)).toMatchObject({ state: 'reserved' });
  });

  it('[ai:settle-and-release] simultaneous settlements and releases of the same usage and of neighboring usages close the accounts, without deadlock', async () => {
    const reservations = await Promise.all(Array.from({ length: 6 }, () => core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 100, limitMicros: 10_000 }), NOW)));
    const [a, b, c, d, e, f] = reservations;
    if (a === undefined || b === undefined || c === undefined || d === undefined || e === undefined || f === undefined) throw new Error('no reservations');
    await Promise.all([
      core.settleAiCall(fx.ctx, a.usageId, settleInput(40), NOW),
      core.settleAiCall(fx.ctx, a.usageId, settleInput(40), NOW),
      core.settleAiCall(fx.ctx, b.usageId, settleInput(100), NOW),
      core.releaseAiCall(fx.ctx, c.usageId, { errorCode: 'timeout' }, NOW),
      core.releaseAiCall(fx.ctx, c.usageId, { errorCode: 'timeout' }, NOW),
      core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 100, limitMicros: 10_000 }), NOW),
      core.settleAiCall(fx.ctx, d.usageId, settleInput(10), NOW),
    ]);
    expect(await budgetOf()).toMatchObject({ spentMicros: 150, reservedMicros: 300, inFlight: 3 });
    expect(await usageOf(e.usageId)).toMatchObject({ state: 'reserved' });
    expect(await usageOf(f.usageId)).toMatchObject({ state: 'reserved' });
    expect(await usageOf(c.usageId)).toMatchObject({ state: 'released', errorCode: 'timeout' });
  });
});

describe('orphan reservation', () => {
  it('[ai:orphan-reservation-recovered] the expired reservation is released by the next reservation (`reservation_expired`) and the ceiling comes back', async () => {
    const orphan = await core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 900, limitMicros: 1_000, expiresInSeconds: 60 }), NOW);
    expect(await domainErrorOf(core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 900, limitMicros: 1_000 }), new Date(NOW.getTime() + 30_000)))).toEqual({ kind: 'conflict', reason: 'ai_daily_limit' });
    expect(await usageOf(orphan.usageId)).toMatchObject({ state: 'reserved' });

    const later = new Date(NOW.getTime() + 61_000);
    await expect(core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 900, limitMicros: 1_000 }), later)).resolves.toMatchObject({ reservedMicros: 900 });
    expect(await usageOf(orphan.usageId)).toMatchObject({ state: 'released', errorCode: 'reservation_expired', costMicros: null });
    expect(await budgetOf()).toMatchObject({ reservedMicros: 900, spentMicros: 0, inFlight: 1, calls: 2 });
  });

  it('[ai:orphan-reservation-recovered] the recovery is recorded even when the reservation that did it is refused', async () => {
    const orphan = await core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 600, limitMicros: 1_000, expiresInSeconds: 30 }), NOW);
    const later = new Date(NOW.getTime() + 45_000);
    expect(await domainErrorOf(core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 5_000, limitMicros: 1_000 }), later))).toEqual({ kind: 'conflict', reason: 'ai_daily_limit' });
    expect(await usageOf(orphan.usageId)).toMatchObject({ state: 'released', errorCode: 'reservation_expired' });
    expect(await budgetOf()).toMatchObject({ reservedMicros: 0, inFlight: 0 });
  });

  it('[ai:orphan-reservation-recovered] only the expired reservations of the same provider and day are reclaimed', async () => {
    const other = await core.reserveAiCall(fx.ctx, reserveInput({ provider: 'openai', expiresInSeconds: 30 }), NOW);
    const sameProviderFresh = await core.reserveAiCall(fx.ctx, reserveInput({ expiresInSeconds: 600 }), NOW);
    await core.reserveAiCall(fx.ctx, reserveInput(), new Date(NOW.getTime() + 45_000));
    expect(await usageOf(other.usageId)).toMatchObject({ state: 'reserved' });
    expect(await usageOf(sameProviderFresh.usageId)).toMatchObject({ state: 'reserved' });
  });
});

describe('the budget day', () => {
  async function ownerId(workspaceId: string): Promise<string> {
    const [member] = await testDb.db.select({ userId: workspaceMembers.userId }).from(workspaceMembers).where(eq(workspaceMembers.workspaceId, workspaceId));
    if (member === undefined) throw new Error('no owner');
    return member.userId;
  }

  it('[ai:day-in-owner-timezone] at 23:30 local the usage falls on the local day, not on UTC; changing the time zone of the owner changes the next day, without touching the old rows', async () => {
    const lateEvening = new Date('2026-11-17T02:30:00.000Z');
    const first = await core.reserveAiCall(fx.ctx, reserveInput(), lateEvening);
    expect(first.day).toBe('2026-11-16');
    expect(await budgetOf(fx.workspaceId, 'anthropic', '2026-11-16')).toMatchObject({ calls: 1 });
    expect(await budgetOf(fx.workspaceId, 'anthropic', '2026-11-17')).toBeUndefined();

    await testDb.db.update(users).set({ timezone: 'Asia/Tokyo' }).where(eq(users.id, await ownerId(fx.workspaceId)));
    const second = await core.reserveAiCall(fx.ctx, reserveInput(), lateEvening);
    expect(second.day).toBe('2026-11-17');
    expect(await budgetOf(fx.workspaceId, 'anthropic', '2026-11-16')).toMatchObject({ calls: 1 });
    expect(await budgetOf(fx.workspaceId, 'anthropic', '2026-11-17')).toMatchObject({ calls: 1 });
  });

  it('[ai:day-in-owner-timezone] the owner is the `owner` member and, without an owner, the America/Sao_Paulo time zone applies', async () => {
    const orphanWorkspace = await createWorkspace(testDb.db);
    const agent = await createAgentActor(testDb.db, { workspaceId: orphanWorkspace.id });
    const ctx = { workspaceId: orphanWorkspace.id, actorId: agent.id };
    const reservation = await core.reserveAiCall(ctx, reserveInput(), new Date('2026-11-17T02:30:00.000Z'));
    expect(reservation.day).toBe('2026-11-16');
  });
});

describe('isolation', () => {
  it('[ai:budget-isolated-by-workspace] the budget of one workspace does not affect the budget of the other, and settling the usage of another workspace is not_found', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const mine = await core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 1_000, limitMicros: 1_000 }), NOW);
    expect(await domainErrorOf(core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 1, limitMicros: 1_000 }), NOW))).toEqual({ kind: 'conflict', reason: 'ai_daily_limit' });
    await expect(core.reserveAiCall(other.ctx, reserveInput({ estimateMicros: 1_000, limitMicros: 1_000 }), NOW)).resolves.toMatchObject({ reservedMicros: 1_000 });

    expect(await domainErrorOf(core.settleAiCall(other.ctx, mine.usageId, settleInput(10), NOW))).toEqual({ kind: 'not_found', resource: 'ai_call' });
    expect(await domainErrorOf(core.releaseAiCall(other.ctx, mine.usageId, { errorCode: 'timeout' }, NOW))).toEqual({ kind: 'not_found', resource: 'ai_call' });
    expect(await budgetOf()).toMatchObject({ reservedMicros: 1_000, spentMicros: 0 });
    expect(await budgetOf(other.workspaceId)).toMatchObject({ reservedMicros: 1_000, calls: 1 });
  });
});

describe('privacy policy on the reservation', () => {
  it('[ai:local-only-policy-refusal] cloud with a `local_only` space in the scope is refused, writing nothing; local and the empty scope pass', async () => {
    const privateSpace = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Private', position: 'a1' });
    await core.setSpaceAiPolicy(fx.ctx, privateSpace.id, { aiPolicy: 'local_only' }, randomUUID());
    const usageBefore = await countRows(aiUsage);
    const budgetsBefore = await countRows(aiBudgets);

    const cloud = await domainErrorOf(core.reserveAiCall(fx.ctx, reserveInput({ scopeSpaceIds: [fx.spaceId, privateSpace.id] }), NOW));
    expect(cloud).toEqual({ kind: 'conflict', reason: 'ai_policy_local_only' });
    expect(await countRows(aiUsage)).toBe(usageBefore);
    expect(await countRows(aiBudgets)).toBe(budgetsBefore);

    await expect(core.reserveAiCall(fx.ctx, reserveInput({ provider: 'ollama', providerKind: 'local', scopeSpaceIds: [privateSpace.id] }), NOW)).resolves.toMatchObject({ provider: 'ollama' });
    await expect(core.reserveAiCall(fx.ctx, reserveInput({ scopeSpaceIds: [] }), NOW)).resolves.toMatchObject({ provider: 'anthropic' });
    await expect(core.reserveAiCall(fx.ctx, reserveInput({ scopeSpaceIds: [fx.spaceId] }), NOW)).resolves.toMatchObject({ provider: 'anthropic' });
    expect(await budgetOf(fx.workspaceId, 'ollama')).toMatchObject({ calls: 1 });
  });

  it('[ai:local-only-policy-refusal] a space from another workspace or one that does not exist is not_found, for cloud and for local', async () => {
    const other = await createCoreFixture(testDb.db, 'Outside workspace');
    const expected = { kind: 'not_found', resource: 'space' };
    expect(await domainErrorOf(core.reserveAiCall(fx.ctx, reserveInput({ scopeSpaceIds: [other.spaceId] }), NOW))).toEqual(expected);
    expect(await domainErrorOf(core.reserveAiCall(fx.ctx, reserveInput({ providerKind: 'local', provider: 'ollama', scopeSpaceIds: [randomUUID()] }), NOW))).toEqual(expected);
    expect(await countRows(aiUsage)).toBe(0);
    expect(await countRows(aiBudgets)).toBe(0);
    await expect(core.reserveAiCall(fx.ctx, reserveInput({ scopeSpaceIds: [fx.spaceId, fx.spaceId] }), NOW)).resolves.toMatchObject({ provider: 'anthropic' });
  });
});

describe('usage of the day', () => {
  it('[ai:usage-today] lists only today, per provider, and writes nothing', async () => {
    const yesterday = new Date(NOW.getTime() - 24 * 3_600_000);
    await core.reserveAiCall(fx.ctx, reserveInput({ provider: 'google' }), yesterday);
    const a = await core.reserveAiCall(fx.ctx, reserveInput({ provider: 'openai', estimateMicros: 300 }), NOW);
    await core.settleAiCall(fx.ctx, a.usageId, settleInput(120), NOW);
    await core.reserveAiCall(fx.ctx, reserveInput({ provider: 'anthropic', estimateMicros: 50 }), NOW);
    const budgetsBefore = await countRows(aiBudgets);
    const usageBefore = await countRows(aiUsage);

    const usage = await core.getAiUsage(fx.ctx, { now: NOW });
    expect(usage.day).toBe(DAY);
    expect(usage.resetsAt).toBe('2026-11-18T03:00:00.000Z');
    expect(usage.budgets.map((budget) => budget.provider)).toEqual(['anthropic', 'openai']);
    expect(usage.budgets[1]).toEqual({ provider: 'openai', day: DAY, limitMicros: 1_000, spentMicros: 120, reservedMicros: 0, calls: 1, inFlight: 0, maxInFlight: 20 });
    expect(usage.budgets[0]).toMatchObject({ reservedMicros: 50, inFlight: 1 });

    expect(await countRows(aiBudgets)).toBe(budgetsBefore);
    expect(await countRows(aiUsage)).toBe(usageBefore);
    expect(await core.getAiUsage((await createCoreFixture(testDb.db, 'Empty')).ctx, { now: NOW })).toMatchObject({ day: DAY, budgets: [] });
    expect(await domainErrorOf(core.getAiUsage({ workspaceId: fx.workspaceId, actorId: randomUUID() }, { now: NOW }))).toEqual({ kind: 'forbidden' });
    const rows = await testDb.db.select({ provider: aiBudgets.provider }).from(aiBudgets).where(eq(aiBudgets.workspaceId, fx.workspaceId)).orderBy(asc(aiBudgets.provider));
    expect(rows.map((row) => row.provider)).toEqual(['anthropic', 'google', 'openai']);
  });
});
