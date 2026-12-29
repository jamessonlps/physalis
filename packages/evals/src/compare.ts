import { EvalMetrics } from '@physalis/contracts';
import { z } from 'zod';
import type { RunIdentity } from './outcome.ts';

export const Baseline = z.strictObject({
  datasetHash: z.string().regex(/^[0-9a-f]{64}$/),
  brainVersion: z.string().min(1),
  metrics: EvalMetrics,
});
export type Baseline = z.infer<typeof Baseline>;

export interface MetricChange {
  readonly path: string;
  readonly before: number;
  readonly after: number;
}

export type Comparison =
  | { readonly kind: 'same'; readonly brainChanged: boolean }
  | { readonly kind: 'corpus_changed' }
  | { readonly kind: 'changed'; readonly brainChanged: boolean; readonly worse: readonly MetricChange[]; readonly better: readonly MetricChange[]; readonly other: readonly MetricChange[] };

export type MetricsTree = number | { readonly [key: string]: MetricsTree };

export function flattenMetrics(value: MetricsTree, prefix = ''): [string, number][] {
  if (typeof value === 'number') return [[prefix, value]];
  return Object.entries(value).flatMap(([key, inner]) => flattenMetrics(inner, prefix === '' ? key : `${prefix}.${key}`));
}

export function direction(path: string): 1 | -1 | 0 {
  if (path === 'wrongAbstentions' || path === 'staleAhead') return -1;
  if (path.endsWith('.questions') || path === 'abstention.total') return 0;
  return 1;
}

export function compareWithBaseline(baseline: Baseline, run: RunIdentity & { readonly metrics: EvalMetrics }): Comparison {
  if (baseline.datasetHash !== run.datasetHash) return { kind: 'corpus_changed' };
  const brainChanged = baseline.brainVersion !== run.brainVersion;
  const before = new Map(flattenMetrics(baseline.metrics));
  const changes = flattenMetrics(run.metrics).flatMap(([path, after]): MetricChange[] => {
    const previous = Number(before.get(path));
    return previous === after ? [] : [{ path, before: previous, after }];
  });
  if (changes.length === 0) return { kind: 'same', brainChanged };
  const signed = (change: MetricChange) => direction(change.path) * (change.after - change.before);
  return {
    kind: 'changed',
    brainChanged,
    worse: changes.filter((change) => signed(change) < 0),
    better: changes.filter((change) => signed(change) > 0),
    other: changes.filter((change) => direction(change.path) === 0),
  };
}

export function exitCodeOf(comparison: Comparison): 0 | 1 {
  return comparison.kind === 'same' ? 0 : 1;
}
