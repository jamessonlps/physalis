import { randomUUID } from 'node:crypto';
import { activity, evalRuns } from '@physalis/db';
import { createCoreFixture, domainErrorOf, FAKE_CLOUD_SPACE, idempotencyEntries, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureEmbeddingSpace } from './embedding-spaces.ts';
import { recordEvalRun } from './eval-runs.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Eval runs workspace');
});

const key = () => `k-${randomUUID()}`;

const score = { questions: 2, hitAt: { '1': 0.5, '3': 1, '5': 1, '10': 1 }, recallAt: { '1': 0.5, '3': 1, '5': 1, '10': 1 }, mrr: 0.75 };
const metrics = {
  overall: score,
  byCategory: { single_source: score, multi_source: score, alias: score, obsolete: score, filtered: score },
  abstention: { total: 6, correct: 6, rate: 1 },
  wrongAbstentions: 0,
  staleAhead: 0,
};

function completed(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'retrieval',
    status: 'completed',
    brainVersion: 'preparation=2;embedding=fake/fake-embedding/64/cosine',
    datasetHash: 'd'.repeat(64),
    embeddingSpace: null,
    startedAt: '2026-11-19T12:00:00.000Z',
    finishedAt: '2026-11-19T12:00:03.000Z',
    questions: 36,
    metrics,
    costMicros: 0,
    latencyP95Ms: 14,
    traceId: 'e'.repeat(32),
    errorCode: null,
    ...overrides,
  };
}

async function runsOf(workspaceId: string) {
  return testDb.db.select().from(evalRuns).where(eq(evalRuns.workspaceId, workspaceId));
}

async function activityCount(workspaceId: string): Promise<number> {
  const [row] = await testDb.db.select({ total: count() }).from(activity).where(eq(activity.workspaceId, workspaceId));
  return row?.total ?? 0;
}

describe('[core:eval-run-write] recordEvalRun', () => {
  it('[core:eval-run-write] writes the completed run with the metrics, with no space and no activity', async () => {
    const before = await activityCount(fx.workspaceId);
    const { response, replayed } = await recordEvalRun(testDb.db, fx.ctx, completed(), key());
    expect(replayed).toBe(false);
    expect(response).toMatchObject({ kind: 'retrieval', status: 'completed', embeddingSpaceId: null, questions: 36, metrics, costMicros: 0, latencyP95Ms: 14, errorCode: null });
    const [row] = await runsOf(fx.workspaceId);
    expect(row).toMatchObject({ id: response.id, status: 'completed', datasetHash: 'd'.repeat(64), traceId: 'e'.repeat(32), metrics });
    expect(row?.finishedAt?.toISOString()).toBe('2026-11-19T12:00:03.000Z');
    expect(await activityCount(fx.workspaceId)).toBe(before);
  });

  it('[core:eval-run-write] a failure writes the code; the space resolves by its identity in the workspace', async () => {
    const space = await ensureEmbeddingSpace(testDb.db, fx.workspaceId, FAKE_CLOUD_SPACE);
    const { response } = await recordEvalRun(
      testDb.db,
      fx.ctx,
      completed({ status: 'failed', metrics: null, errorCode: 'index_incomplete', embeddingSpace: FAKE_CLOUD_SPACE }),
      key(),
    );
    expect(response).toMatchObject({ status: 'failed', errorCode: 'index_incomplete', metrics: null, embeddingSpaceId: space.id });
    const other = await createCoreFixture(testDb.db, 'Another workspace of eval runs');
    expect(await domainErrorOf(recordEvalRun(testDb.db, other.ctx, completed({ embeddingSpace: FAKE_CLOUD_SPACE }), key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['embeddingSpace'], code: 'embedding_space_unknown' }],
    });
  });

  it('[core:eval-run-write] a repeat returns the stored run; another request with the same key is conflict', async () => {
    const same = key();
    const first = await recordEvalRun(testDb.db, fx.ctx, completed(), same);
    const again = await recordEvalRun(testDb.db, fx.ctx, completed(), same);
    expect(again).toEqual({ response: first.response, replayed: true });
    expect(await domainErrorOf(recordEvalRun(testDb.db, fx.ctx, completed({ questions: 35 }), same))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect(await runsOf(fx.workspaceId)).toHaveLength(1);
  });

  it('[core:eval-run-write] an agent is forbidden without consuming the key; running is refused', async () => {
    const agentKey = key();
    expect(await domainErrorOf(recordEvalRun(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.agentActorId }, completed(), agentKey))).toEqual({ kind: 'forbidden' });
    expect(await idempotencyEntries(testDb.db, fx.workspaceId)).toEqual([]);
    expect(await domainErrorOf(recordEvalRun(testDb.db, fx.ctx, completed({ status: 'running' }), key()))).toMatchObject({ kind: 'validation' });
    expect(await runsOf(fx.workspaceId)).toEqual([]);
  });

  it('[core:eval-run-write] a refused database check becomes validation; another database error goes on as PersistenceError', async () => {
    expect(await domainErrorOf(recordEvalRun(testDb.db, fx.ctx, completed({ finishedAt: '2026-11-19T11:59:59.000Z' }), key()))).toEqual({
      kind: 'validation',
      issues: [{ path: [], code: 'eval_run_check' }],
    });
    const outOfRange = recordEvalRun(testDb.db, fx.ctx, completed({ latencyP95Ms: 3_000_000_000 }), key());
    await expect(outOfRange).rejects.toBeInstanceOf(PersistenceError);
    await expect(outOfRange).rejects.toMatchObject({ code: '22003' });
    expect(await runsOf(fx.workspaceId)).toEqual([]);
    expect(await idempotencyEntries(testDb.db, fx.workspaceId)).toEqual([]);
  });
});
