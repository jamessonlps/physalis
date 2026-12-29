import { EVAL_ANSWERED_CATEGORIES, type EvalScore } from '@physalis/contracts';
import { leaks } from './abstention.ts';
import type { Comparison, MetricChange } from './compare.ts';
import type { CompletedRun } from './outcome.ts';

export function decimal(value: number): string {
  return value.toFixed(4);
}

function scoreLine(label: string, score: EvalScore): string {
  const k = (values: EvalScore['hitAt']) => `${decimal(values['1'])} ${decimal(values['3'])} ${decimal(values['5'])} ${decimal(values['10'])}`;
  return `${label.padEnd(15)} ${String(score.questions).padStart(3)}  hit@1,3,5,10 ${k(score.hitAt)}  recall@1,3,5,10 ${k(score.recallAt)}  MRR ${decimal(score.mrr)}`;
}

export function formatRunReport(run: CompletedRun): string {
  const { metrics } = run;
  const leaked = leaks(run.results);
  const lines = [
    `Golden set: run ${run.runId}`,
    `Corpus ${run.datasetHash}`,
    `Brain ${run.brainVersion}`,
    `Search latency p95: ${run.latencyP95Ms === null ? 'not measured' : `${String(run.latencyP95Ms)} ms`}`,
    '',
    scoreLine('overall', metrics.overall),
    ...EVAL_ANSWERED_CATEGORIES.map((category) => scoreLine(category, metrics.byCategory[category])),
    '',
    `False premise: ${String(metrics.abstention.correct)} of ${String(metrics.abstention.total)} abstained (rate ${decimal(metrics.abstention.rate)})`,
    leaked.length === 0 ? 'No false premise leaked an item.' : `Leaked an item: ${leaked.join(', ')}`,
    `Stale ahead of the expected: ${String(metrics.staleAhead)}`,
    `With an answer and no item: ${String(metrics.wrongAbstentions)}`,
  ];
  return lines.join('\n');
}

function changeLine(change: MetricChange): string {
  return `  ${change.path}: ${decimal(change.before)} -> ${decimal(change.after)}`;
}

export function formatComparison(comparison: Comparison): string {
  if (comparison.kind === 'corpus_changed') return 'The corpus changed: the hash is not the baseline one. Review it and run with --update-baseline.';
  const brain = comparison.brainChanged ? ['The Brain version changed since the baseline.'] : [];
  if (comparison.kind === 'same') return [...brain, 'Same as the baseline.'].join('\n');
  const section = (title: string, changes: readonly MetricChange[]) => (changes.length === 0 ? [] : [title, ...changes.map(changeLine)]);
  return [
    ...brain,
    'Different from the baseline.',
    ...section('Got worse:', comparison.worse),
    ...section('Got better:', comparison.better),
    ...section('Changed:', comparison.other),
  ].join('\n');
}
