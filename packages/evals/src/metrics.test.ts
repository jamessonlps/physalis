import { describe, expect, it } from 'vitest';
import { abstained, abstentionOf, leaks, wrongAbstentions } from './abstention.ts';
import { aggregate, computeMetrics, round4, scoreQuestion, staleAhead, type QuestionResult } from './metrics.ts';

function returnedWith(length: number, at: Readonly<Record<number, string>>): string[] {
  return Array.from({ length }, (_, index) => at[index + 1] ?? `X-${String(index + 1)}`);
}

function result(overrides: Partial<QuestionResult>): QuestionResult {
  return { id: 'q', category: 'single_source', expected: ['TASK-1'], avoid: [], returned: [], ...overrides };
}

describe('[evals:metrics-formulas] hit@k, recall@k, reciprocal rank, MRR, stale-ahead and rounding', () => {
  it('[evals:metrics-formulas] expected item at position 1: everything is 1', () => {
    expect(scoreQuestion(result({ returned: ['TASK-1', 'TASK-2'] }))).toEqual({
      hitAt: { 1: 1, 3: 1, 5: 1, 10: 1 },
      recallAt: { 1: 1, 3: 1, 5: 1, 10: 1 },
      reciprocalRank: 1,
    });
  });

  it('[evals:metrics-formulas] expected item at position 4: hit only from k = 5, reciprocal rank 1/4', () => {
    expect(scoreQuestion(result({ returned: returnedWith(10, { 4: 'TASK-1' }) }))).toEqual({
      hitAt: { 1: 0, 3: 0, 5: 1, 10: 1 },
      recallAt: { 1: 0, 3: 0, 5: 1, 10: 1 },
      reciprocalRank: 0.25,
    });
  });

  it('[evals:metrics-formulas] expected item at position 11: outside the first 10, everything is 0', () => {
    expect(scoreQuestion(result({ returned: returnedWith(11, { 11: 'TASK-1' }) }))).toEqual({
      hitAt: { 1: 0, 3: 0, 5: 0, 10: 0 },
      recallAt: { 1: 0, 3: 0, 5: 0, 10: 0 },
      reciprocalRank: 0,
    });
  });

  it('[evals:metrics-formulas] several expected items: recall is the fraction, the rank is that of the first', () => {
    const score = scoreQuestion(result({ expected: ['TASK-1', 'DOC-1', 'TASK-9'], returned: returnedWith(10, { 2: 'DOC-1', 6: 'TASK-1' }) }));
    expect(score.hitAt).toEqual({ 1: 0, 3: 1, 5: 1, 10: 1 });
    expect(score.recallAt).toEqual({ 1: 0, 3: 1 / 3, 5: 1 / 3, 10: 2 / 3 });
    expect(score.reciprocalRank).toBe(0.5);
  });

  it('[evals:metrics-formulas] empty list: everything is 0; a group with no answered questions: zeros', () => {
    expect(scoreQuestion(result({ returned: [] })).reciprocalRank).toBe(0);
    const empty = { '1': 0, '3': 0, '5': 0, '10': 0 };
    expect(aggregate([])).toEqual({ questions: 0, hitAt: empty, recallAt: empty, mrr: 0 });
    expect(aggregate([result({ category: 'false_premise', expected: [] })])).toEqual({ questions: 0, hitAt: empty, recallAt: empty, mrr: 0 });
  });

  it('[evals:metrics-formulas] MRR is the mean of the reciprocal rank, over the answered questions only, to 4 decimal places', () => {
    const results = [
      result({ returned: ['TASK-1'] }),
      result({ returned: ['X', 'X', 'TASK-1'] }),
      result({ returned: [] }),
      result({ category: 'false_premise', expected: [], returned: ['TASK-5'] }),
    ];
    expect(aggregate(results)).toEqual({
      questions: 3,
      hitAt: { '1': 0.3333, '3': 0.6667, '5': 0.6667, '10': 0.6667 },
      recallAt: { '1': 0.3333, '3': 0.6667, '5': 0.6667, '10': 0.6667 },
      mrr: 0.4444,
    });
    expect(round4(1 / 3)).toBe(0.3333);
    expect(round4(2 / 3)).toBe(0.6667);
    expect(round4(0.123_45)).toBe(0.1235);
  });

  it('[evals:metrics-formulas] staleAhead: the obsolete item above the first expected one, or present with no expected item', () => {
    expect(
      staleAhead([
        result({ avoid: ['TASK-9'], returned: ['TASK-9', 'TASK-1'] }),
        result({ avoid: ['TASK-9'], returned: ['TASK-1', 'TASK-9'] }),
        result({ avoid: ['TASK-9'], returned: ['TASK-9'] }),
        result({ avoid: ['TASK-9'], returned: ['TASK-1'] }),
        result({ avoid: [], returned: ['TASK-9'] }),
      ]),
    ).toBe(2);
  });

  it('[evals:metrics-formulas] computeMetrics combines the overall, the answered categories, the abstention and the counters', () => {
    const metrics = computeMetrics([
      result({ id: 'a', returned: ['TASK-1'] }),
      result({ id: 'b', category: 'obsolete', avoid: ['TASK-2'], returned: ['TASK-2', 'TASK-1'] }),
      result({ id: 'c', category: 'alias', returned: [] }),
      result({ id: 'd', category: 'false_premise', expected: [], returned: [] }),
    ]);
    expect(metrics.overall).toMatchObject({ questions: 3, mrr: 0.5 });
    expect(metrics.byCategory.single_source.mrr).toBe(1);
    expect(metrics.byCategory.obsolete.mrr).toBe(0.5);
    expect(metrics.byCategory.alias).toMatchObject({ questions: 1, mrr: 0 });
    expect(metrics.byCategory.filtered.questions).toBe(0);
    expect(metrics).toMatchObject({ abstention: { total: 1, correct: 1, rate: 1 }, wrongAbstentions: 1, staleAhead: 1 });
  });
});

describe('[evals:abstention-rule] abstention is the empty list', () => {
  it('[evals:abstention-rule] an empty list abstains; a list with an item on a false premise does not', () => {
    expect(abstained({ returned: [] })).toBe(true);
    expect(abstained({ returned: ['TASK-1'] })).toBe(false);
    const results = [
      { id: 'f1', category: 'false_premise', expected: [], returned: [] },
      { id: 'f2', category: 'false_premise', expected: [], returned: ['TASK-3'] },
      { id: 'f3', category: 'false_premise', expected: [], returned: [] },
    ];
    expect(abstentionOf(results)).toEqual({ total: 3, correct: 2, rate: 0.6667 });
    expect(leaks(results)).toEqual(['f2']);
  });

  it('[evals:abstention-rule] an answered question with an empty list counts as wrongAbstentions; with no false premise, the rate is 1', () => {
    const results = [
      { id: 'a', category: 'single_source', expected: ['TASK-1'], returned: [] },
      { id: 'b', category: 'alias', expected: ['TASK-2'], returned: ['TASK-2'] },
      { id: 'c', category: 'false_premise', expected: [], returned: [] },
    ];
    expect(wrongAbstentions(results)).toBe(1);
    expect(leaks(results)).toEqual([]);
    expect(abstentionOf(results.filter((entry) => entry.category !== 'false_premise'))).toEqual({ total: 0, correct: 0, rate: 1 });
  });
});
