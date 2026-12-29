import {
  createBrainChatScope,
  createChatConversation,
  createChatRating,
  createEvalRun,
  createGoldenCandidate,
  expectPostgresRefusal,
  insertChatMessage,
  openTestDb,
  PG_ERROR,
  type BrainChatScope,
  type TestDb,
} from '@physalis/testing';
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chatMessages, chatRatings, goldenReviewQueue } from './schema/index.ts';

let testDb: TestDb;
let scope: BrainChatScope;

beforeAll(async () => {
  testDb = await openTestDb();
  scope = await createBrainChatScope(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

const db = () => testDb.db;
const { checkViolation, uniqueViolation, foreignKeyViolation } = PG_ERROR;
const DAY_MS = 86_400_000;

async function newDownRating() {
  const { item } = await createChatConversation(db(), { workspaceId: scope.workspaceId, authorActorId: scope.actorId });
  const answer = await insertChatMessage(db(), { workspaceId: scope.workspaceId, conversationItemId: item.id, role: 'assistant' });
  const rating = await createChatRating(db(), { workspaceId: scope.workspaceId, messageId: answer.id, actorId: scope.actorId, rating: 'down', reason: 'not_found' });
  return { answer, rating };
}

describe('golden set review queue', () => {
  it('[db:golden-queue-state] the same rating twice is refused; pending with a decision, decided without a decider or without a date, and a cause outside the enum are refused too; deleting a rating that has a candidate is refused', async () => {
    const { answer, rating } = await newDownRating();
    const candidate = await createGoldenCandidate(db(), { workspaceId: scope.workspaceId, ratingId: rating.id });
    expect(candidate).toMatchObject({ cause: 'search', state: 'pending', decidedAt: null, decidedByActorId: null, note: null });

    await expectPostgresRefusal(createGoldenCandidate(db(), { workspaceId: scope.workspaceId, ratingId: rating.id }), {
      code: uniqueViolation,
      constraint: 'golden_review_queue_rating_unique',
    });

    const state = { code: checkViolation, constraint: 'golden_review_queue_state_check' };
    const decided = { decidedByActorId: scope.actorId, decidedAt: new Date(Date.now() + 60_000) };
    const fresh = async () => (await newDownRating()).rating.id;
    const candidateFor = async (overrides: Partial<Parameters<typeof createGoldenCandidate>[1]>) =>
      createGoldenCandidate(db(), { workspaceId: scope.workspaceId, ratingId: await fresh(), ...overrides });

    await expectPostgresRefusal(candidateFor({ ...decided }), state);
    await expectPostgresRefusal(candidateFor({ decidedAt: decided.decidedAt }), state);
    await expectPostgresRefusal(candidateFor({ decidedByActorId: decided.decidedByActorId }), state);
    for (const next of ['accepted', 'rejected'] as const) {
      await expectPostgresRefusal(candidateFor({ state: next }), state);
      await expectPostgresRefusal(candidateFor({ state: next, decidedAt: decided.decidedAt }), state);
      await expectPostgresRefusal(candidateFor({ state: next, decidedByActorId: decided.decidedByActorId }), state);
      await expect(candidateFor({ state: next, ...decided, cause: 'ranking', note: 'Reviewed' })).resolves.toMatchObject({ state: next, cause: 'ranking', note: 'Reviewed' });
    }
    await expectPostgresRefusal(candidateFor({ state: 'accepted', ...decided, decidedAt: new Date(0) }), {
      code: checkViolation,
      constraint: 'golden_review_queue_decided_at_check',
    });
    for (const note of ['', '   ', 'a'.repeat(1001)]) {
      await expectPostgresRefusal(candidateFor({ note }), { code: checkViolation, constraint: 'golden_review_queue_note_check' });
    }
    await expectPostgresRefusal(
      testDb.pool.query(`INSERT INTO golden_review_queue (workspace_id, rating_id, cause) VALUES ($1, $2, 'made-up')`, [scope.workspaceId, await fresh()]),
      { code: PG_ERROR.invalidTextRepresentation },
    );

    await expectPostgresRefusal(db().update(goldenReviewQueue).set({ state: 'accepted' }).where(eq(goldenReviewQueue.id, candidate.id)), state);
    await db().update(goldenReviewQueue).set({ state: 'accepted', cause: 'context', ...decided }).where(eq(goldenReviewQueue.id, candidate.id));
    const [after] = await db().select().from(goldenReviewQueue).where(eq(goldenReviewQueue.id, candidate.id));
    expect(after).toMatchObject({ state: 'accepted', cause: 'context' });

    const refused = { code: foreignKeyViolation, constraint: 'golden_review_queue_rating_fk' };
    await expectPostgresRefusal(db().delete(chatRatings).where(eq(chatRatings.id, rating.id)), refused);
    await expectPostgresRefusal(db().delete(chatMessages).where(eq(chatMessages.id, answer.id)), refused);
    expect(await db().select().from(chatRatings).where(eq(chatRatings.id, rating.id))).toHaveLength(1);
  });
});

describe('evaluation runs', () => {
  const run = (overrides: Partial<Parameters<typeof createEvalRun>[1]> = {}) => createEvalRun(db(), { workspaceId: scope.workspaceId, ...overrides });
  const state = { code: checkViolation, constraint: 'eval_runs_state_check' };
  const hex = (bytes: number) => randomBytes(bytes).toString('hex');

  it('[db:eval-run-state] running with finished_at, completed without metrics, failed without error_code, an end before the start, metrics that are not an object and a set hash that is not hex are refused', async () => {
    await expect(run()).resolves.toMatchObject({ status: 'running', finishedAt: null, metrics: null, costMicros: 0, embeddingSpaceId: null });

    const finishedAt = new Date(Date.now() + 60_000);
    const metrics = { recallAt5: 0.8, hitAt5: 0.9, mrr: 0.7, byCategory: { tasks: { recallAt5: 0.75 } } };
    await expectPostgresRefusal(run({ finishedAt }), state);
    await expectPostgresRefusal(run({ status: 'completed' }), state);
    await expectPostgresRefusal(run({ status: 'completed', finishedAt }), state);
    await expectPostgresRefusal(run({ status: 'completed', metrics }), state);
    await expectPostgresRefusal(run({ status: 'failed', finishedAt }), state);
    await expectPostgresRefusal(run({ status: 'failed', errorCode: 'provider_error' }), state);
    await expectPostgresRefusal(run({ status: 'running', errorCode: 'provider_error' }), state);
    await expectPostgresRefusal(run({ status: 'completed', finishedAt, metrics, errorCode: 'provider_error' }), state);

    await expect(run({ status: 'completed', finishedAt, metrics, questions: 40, costMicros: 1500, latencyP95Ms: 800 })).resolves.toMatchObject({
      status: 'completed',
      metrics,
      questions: 40,
    });
    await expect(run({ status: 'failed', finishedAt, errorCode: 'provider_error' })).resolves.toMatchObject({ status: 'failed' });
    const space = scope.spaceId;
    await expect(run({ kind: 'answers', embeddingSpaceId: space })).resolves.toMatchObject({ kind: 'answers', embeddingSpaceId: space });

    await expectPostgresRefusal(run({ status: 'completed', finishedAt: new Date(Date.now() - DAY_MS), metrics }), {
      code: checkViolation,
      constraint: 'eval_runs_finished_check',
    });
    for (const bad of [[], 'text', 3]) {
      await expectPostgresRefusal(run({ status: 'completed', finishedAt, metrics: bad }), { code: checkViolation, constraint: 'eval_runs_metrics_check' });
    }
    for (const datasetHash of ['abc', 'Z'.repeat(64), hex(31), `${hex(32)}0`]) {
      await expectPostgresRefusal(run({ datasetHash }), { code: checkViolation, constraint: 'eval_runs_dataset_hash_check' });
    }
    await expectPostgresRefusal(run({ questions: -1 }), { code: checkViolation, constraint: 'eval_runs_questions_check' });
    await expectPostgresRefusal(run({ costMicros: -1 }), { code: checkViolation, constraint: 'eval_runs_cost_check' });
    await expectPostgresRefusal(run({ latencyP95Ms: -1 }), { code: checkViolation, constraint: 'eval_runs_latency_check' });
    await expectPostgresRefusal(run({ brainVersion: ' version' }), { code: checkViolation, constraint: 'eval_runs_brain_version_check' });
    await expectPostgresRefusal(run({ traceId: 'not hex' }), { code: checkViolation, constraint: 'eval_runs_trace_check' });
    await expectPostgresRefusal(run({ status: 'failed', finishedAt, errorCode: 'Error With Uppercase' }), { code: checkViolation, constraint: 'eval_runs_error_code_check' });
  });
});
