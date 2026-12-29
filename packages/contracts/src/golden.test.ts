import { describe, expect, it } from 'vitest';
import {
  CHAT_FEEDBACK_NOTE_MAX,
  DOMAIN_RESOURCES,
  EVAL_ANSWERED_CATEGORIES,
  EVAL_CATEGORIES,
  EVAL_KS,
  EVAL_RUN_KINDS,
  EVAL_RUN_STATUSES,
  EvalMetrics,
  EvalRunOutput,
  GOLDEN_CAUSES,
  GOLDEN_PAGE_LIMIT_DEFAULT,
  GOLDEN_PAGE_LIMIT_MAX,
  GOLDEN_REVIEW_STATES,
  GoldenCandidate,
  GoldenDecisionInput,
  GoldenDecisionResponse,
  ListGoldenReviewInput,
  ListGoldenReviewOutput,
  RecordEvalRunInput,
} from './index.ts';

const id = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const NOW = '2026-11-19T12:00:00.000Z';
const LATER = '2026-11-19T12:00:05.000Z';

const score = { questions: 4, hitAt: { '1': 0.5, '3': 0.75, '5': 1, '10': 1 }, recallAt: { '1': 0.5, '3': 0.75, '5': 1, '10': 1 }, mrr: 0.6667 };
const metrics = {
  overall: score,
  byCategory: { single_source: score, multi_source: score, alias: score, obsolete: score, filtered: score },
  abstention: { total: 6, correct: 6, rate: 1 },
  wrongAbstentions: 0,
  staleAhead: 1,
};

const run = {
  kind: 'retrieval',
  status: 'completed',
  brainVersion: 'preparation=2;embedding=fake/fake-embedding/64/cosine',
  datasetHash: 'a'.repeat(64),
  embeddingSpace: { provider: 'fake', model: 'fake-embedding', dimension: 64 },
  startedAt: NOW,
  finishedAt: LATER,
  questions: 36,
  metrics,
  costMicros: 0,
  latencyP95Ms: 12,
  traceId: 'b'.repeat(32),
  errorCode: null,
};

const candidate = {
  id: id(1),
  state: 'pending',
  cause: 'search',
  suggestedCause: 'search',
  rating: { reason: 'not_found', note: 'Missed the deadline' },
  conversation: { id: id(2), title: 'Contract deadline' },
  question: { id: id(3), markdown: 'What is the deadline?' },
  answer: {
    id: id(4),
    markdown: 'The deadline is Friday [1].',
    status: 'done',
    citations: [{ n: 1, kind: 'task', ref: 'TASK-1', title: 'Contract', revision: 1, excerpt: 'Friday', where: null, fileId: null }],
    unsupportedClaims: 1,
  },
  createdAt: NOW,
  decidedAt: null,
  decidedByActorId: null,
  note: null,
};

describe('[contracts:golden-set] the review queue and the evaluation rounds', () => {
  it('[contracts:golden-set] the closed lists: causes, states, categories, cut-offs and round kinds; golden_candidate in the resources', () => {
    expect(GOLDEN_CAUSES).toEqual(['search', 'ranking', 'context', 'reasoning', 'outdated', 'other']);
    expect(GOLDEN_REVIEW_STATES).toEqual(['pending', 'accepted', 'rejected']);
    expect(EVAL_CATEGORIES).toEqual(['single_source', 'multi_source', 'alias', 'obsolete', 'filtered', 'false_premise']);
    expect(EVAL_ANSWERED_CATEGORIES).toEqual(EVAL_CATEGORIES.filter((category) => category !== 'false_premise'));
    expect(EVAL_KS).toEqual([1, 3, 5, 10]);
    expect(EVAL_RUN_KINDS).toEqual(['retrieval', 'answers']);
    expect(EVAL_RUN_STATUSES).toEqual(['running', 'completed', 'failed']);
    expect(DOMAIN_RESOURCES).toContain('golden_candidate');
  });

  it('[contracts:golden-set] GoldenCandidate is strict: no model, provider, cost or trace', () => {
    expect(GoldenCandidate.parse(candidate)).toEqual(candidate);
    expect(GoldenCandidate.safeParse({ ...candidate, model: 'x' }).success).toBe(false);
    expect(GoldenCandidate.safeParse({ ...candidate, answer: { ...candidate.answer, costMicros: 1 } }).success).toBe(false);
    expect(GoldenCandidate.safeParse({ ...candidate, answer: { ...candidate.answer, status: 'failed' } }).success).toBe(false);
    expect(GoldenCandidate.safeParse({ ...candidate, question: null }).success).toBe(true);
    expect(GoldenDecisionResponse.parse({ candidate })).toEqual({ candidate });
  });

  it('[contracts:golden-set] the decision: cause only on accept, note trimmed from 1 up to the cap', () => {
    expect(GoldenDecisionInput.parse({ decision: 'accept' })).toEqual({ decision: 'accept' });
    expect(GoldenDecisionInput.parse({ decision: 'accept', cause: 'ranking', note: '  good  ' })).toEqual({ decision: 'accept', cause: 'ranking', note: 'good' });
    expect(GoldenDecisionInput.parse({ decision: 'reject', note: 'not a failure' })).toEqual({ decision: 'reject', note: 'not a failure' });
    expect(GoldenDecisionInput.safeParse({ decision: 'reject', cause: 'search' }).success).toBe(false);
    expect(GoldenDecisionInput.safeParse({ decision: 'accept', cause: 'unknown' }).success).toBe(false);
    expect(GoldenDecisionInput.safeParse({ decision: 'accept', note: '   ' }).success).toBe(false);
    expect(GoldenDecisionInput.safeParse({ decision: 'accept', note: 'x'.repeat(CHAT_FEEDBACK_NOTE_MAX) }).success).toBe(true);
    expect(GoldenDecisionInput.safeParse({ decision: 'accept', note: 'x'.repeat(CHAT_FEEDBACK_NOTE_MAX + 1) }).success).toBe(false);
    expect(GoldenDecisionInput.safeParse({ decision: 'approve' }).success).toBe(false);
  });

  it('[contracts:golden-set] the page: default limit 25, 1 to 50, optional state and output with the count', () => {
    expect(ListGoldenReviewInput.parse({})).toEqual({ limit: GOLDEN_PAGE_LIMIT_DEFAULT });
    expect(GOLDEN_PAGE_LIMIT_DEFAULT).toBe(25);
    expect(ListGoldenReviewInput.parse({ state: 'accepted', cursor: 'abc', limit: GOLDEN_PAGE_LIMIT_MAX })).toEqual({ state: 'accepted', cursor: 'abc', limit: 50 });
    expect(ListGoldenReviewInput.safeParse({ limit: 0 }).success).toBe(false);
    expect(ListGoldenReviewInput.safeParse({ limit: 51 }).success).toBe(false);
    expect(ListGoldenReviewInput.safeParse({ state: 'expired' }).success).toBe(false);
    expect(ListGoldenReviewOutput.parse({ items: [candidate], nextCursor: null, pendingCount: 1 }).pendingCount).toBe(1);
    expect(ListGoldenReviewOutput.safeParse({ items: [], nextCursor: null, pendingCount: -1 }).success).toBe(false);
  });

  it('[contracts:golden-set] EvalMetrics: ratios between 0 and 1, the four cut-offs and the five categories with an answer', () => {
    expect(EvalMetrics.parse(metrics)).toEqual(metrics);
    expect(EvalMetrics.safeParse({ ...metrics, overall: { ...score, mrr: 1.5 } }).success).toBe(false);
    expect(EvalMetrics.safeParse({ ...metrics, overall: { ...score, hitAt: { '1': 1, '3': 1, '5': 1 } } }).success).toBe(false);
    expect(EvalMetrics.safeParse({ ...metrics, byCategory: { ...metrics.byCategory, false_premise: score } }).success).toBe(false);
    expect(EvalMetrics.safeParse({ ...metrics, latencyMs: 3 }).success).toBe(false);
  });

  it('[contracts:golden-set] RecordEvalRunInput follows the database checks: finished with metrics, failed with a code, running refused', () => {
    expect(RecordEvalRunInput.parse(run)).toEqual(run);
    const failed = { ...run, status: 'failed', metrics: null, errorCode: 'index_incomplete' };
    expect(RecordEvalRunInput.parse(failed)).toEqual(failed);
    expect(RecordEvalRunInput.safeParse({ ...run, status: 'running' }).success).toBe(false);
    expect(RecordEvalRunInput.safeParse({ ...run, metrics: null }).success).toBe(false);
    expect(RecordEvalRunInput.safeParse({ ...run, errorCode: 'x' }).success).toBe(false);
    expect(RecordEvalRunInput.safeParse({ ...failed, errorCode: null }).success).toBe(false);
    expect(RecordEvalRunInput.safeParse({ ...failed, errorCode: 'Index-Incomplete' }).success).toBe(false);
    expect(RecordEvalRunInput.safeParse({ ...run, datasetHash: 'A'.repeat(64) }).success).toBe(false);
    expect(RecordEvalRunInput.safeParse({ ...run, traceId: 'c'.repeat(31) }).success).toBe(false);
    expect(RecordEvalRunInput.safeParse({ ...run, brainVersion: ' ' }).success).toBe(false);
    expect(RecordEvalRunInput.safeParse({ ...run, brainVersion: 'x'.repeat(201) }).success).toBe(false);
    expect(RecordEvalRunInput.safeParse({ ...run, questions: -1 }).success).toBe(false);
    expect(RecordEvalRunInput.safeParse({ ...run, costMicros: -1 }).success).toBe(false);
    expect(RecordEvalRunInput.safeParse({ ...run, latencyP95Ms: -1 }).success).toBe(false);
    expect(RecordEvalRunInput.safeParse({ ...run, embeddingSpace: { provider: 'Fake', model: 'm', dimension: 64 } }).success).toBe(false);
    expect(RecordEvalRunInput.safeParse({ ...run, kind: 'answers', embeddingSpace: null, latencyP95Ms: null, traceId: null }).success).toBe(true);
    const output = { ...run, id: 'c0000000-0000-4000-8000-000000000001', embeddingSpaceId: null };
    Reflect.deleteProperty(output, 'embeddingSpace');
    expect(EvalRunOutput.parse(output)).toEqual(output);
  });
});
