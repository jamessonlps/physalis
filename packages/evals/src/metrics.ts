import { EVAL_ANSWERED_CATEGORIES, EvalMetrics, type EvalK, type EvalCategory, type EvalScore } from '@physalis/contracts';
import { abstentionOf, wrongAbstentions } from './abstention.ts';

export interface QuestionResult {
  readonly id: string;
  readonly category: EvalCategory;
  readonly expected: readonly string[];
  readonly avoid: readonly string[];
  readonly returned: readonly string[];
}

export interface QuestionScore {
  readonly hitAt: Readonly<Record<EvalK, number>>;
  readonly recallAt: Readonly<Record<EvalK, number>>;
  readonly reciprocalRank: number;
}

export function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function firstExpected(result: QuestionResult): number | null {
  const index = result.returned.slice(0, 10).findIndex((ref) => result.expected.includes(ref));
  return index === -1 ? null : index + 1;
}

export function scoreQuestion(result: QuestionResult): QuestionScore {
  const at = (k: number) => {
    const top = result.returned.slice(0, k);
    const found = result.expected.filter((ref) => top.includes(ref)).length;
    return { hit: found > 0 ? 1 : 0, recall: found / result.expected.length };
  };
  const [k1, k3, k5, k10] = [at(1), at(3), at(5), at(10)];
  const first = firstExpected(result);
  return {
    hitAt: { 1: k1.hit, 3: k3.hit, 5: k5.hit, 10: k10.hit },
    recallAt: { 1: k1.recall, 3: k3.recall, 5: k5.recall, 10: k10.recall },
    reciprocalRank: first === null ? 0 : 1 / first,
  };
}

export function aggregate(results: readonly QuestionResult[]): EvalScore {
  const scores = results.filter((result) => result.expected.length > 0).map(scoreQuestion);
  const mean = (pick: (score: QuestionScore) => number) => (scores.length === 0 ? 0 : round4(scores.reduce((sum, score) => sum + pick(score), 0) / scores.length));
  const perK = (pick: (score: QuestionScore) => Readonly<Record<EvalK, number>>) => ({
    '1': mean((score) => pick(score)[1]),
    '3': mean((score) => pick(score)[3]),
    '5': mean((score) => pick(score)[5]),
    '10': mean((score) => pick(score)[10]),
  });
  return { questions: scores.length, hitAt: perK((score) => score.hitAt), recallAt: perK((score) => score.recallAt), mrr: mean((score) => score.reciprocalRank) };
}

export function staleAhead(results: readonly QuestionResult[]): number {
  return results.filter((result) => {
    if (result.avoid.length === 0) return false;
    const firstAvoid = result.returned.findIndex((ref) => result.avoid.includes(ref));
    if (firstAvoid === -1) return false;
    const first = result.returned.findIndex((ref) => result.expected.includes(ref));
    return first === -1 || firstAvoid < first;
  }).length;
}

export function computeMetrics(results: readonly QuestionResult[]): EvalMetrics {
  const byCategory = Object.fromEntries(EVAL_ANSWERED_CATEGORIES.map((category) => [category, aggregate(results.filter((result) => result.category === category))]));
  return EvalMetrics.parse({
    overall: aggregate(results),
    byCategory,
    abstention: abstentionOf(results),
    wrongAbstentions: wrongAbstentions(results),
    staleAhead: staleAhead(results),
  });
}
