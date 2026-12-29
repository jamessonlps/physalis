import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EvalMetrics } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { brainVersionOf, p95 } from './brain-version.ts';
import { describeFailure, parseArgs, runCli, UPDATE_BASELINE_FLAG, type CliDeps } from './cli.ts';
import { Baseline, compareWithBaseline, direction, exitCodeOf, flattenMetrics } from './compare.ts';
import { datasetHash, parseCorpus } from './corpus.ts';
import type { CompletedRun, RunOutcome } from './outcome.ts';
import { decimal, formatComparison, formatRunReport } from './report.ts';

const ROOT = join(import.meta.dirname, '..');
const corpus = parseCorpus(JSON.parse(readFileSync(join(ROOT, 'corpus', 'golden-set.json'), 'utf8')));
const baseline = Baseline.parse(JSON.parse(readFileSync(join(ROOT, 'baseline.json'), 'utf8')));

function withValue(metrics: EvalMetrics, path: string, value: number): EvalMetrics {
  const copy: unknown = JSON.parse(JSON.stringify(metrics));
  const parts = path.split('.');
  let node: unknown = copy;
  for (const part of parts.slice(0, -1)) node = Reflect.get(Object(node), part);
  Reflect.set(Object(node), parts.at(-1) ?? '', value);
  return Baseline.shape.metrics.parse(copy);
}

function completedRun(metrics: EvalMetrics, overrides: Partial<CompletedRun> = {}): CompletedRun {
  return {
    status: 'completed',
    runId: 'run-1',
    datasetHash: baseline.datasetHash,
    brainVersion: baseline.brainVersion,
    metrics,
    results: [],
    latencyP95Ms: 7,
    refs: new Map(),
    ...overrides,
  };
}

function cli(outcome: RunOutcome | Error, args: string[] = [], stored: unknown = baseline) {
  const printed: string[] = [];
  const written: unknown[] = [];
  const deps: CliDeps = {
    args,
    execute: () => (outcome instanceof Error ? Promise.reject(outcome) : Promise.resolve(outcome)),
    readBaseline: () => {
      if (stored instanceof Error) throw stored;
      return stored;
    },
    writeBaseline: (value) => written.push(value),
    print: (text) => printed.push(text),
  };
  return { deps, printed, written };
}

describe('[evals:corpus-baseline] the versioned baseline and the comparison', () => {
  it('[evals:corpus-baseline] baseline.json has the datasetHash of the current corpus and the Brain version of the fake port', () => {
    expect(baseline.datasetHash).toBe(datasetHash(corpus));
    expect(baseline.brainVersion).toBe(brainVersionOf({ provider: 'fake', model: 'fake-embedding', dimension: 64 }));
    expect(brainVersionOf(null)).toBe('preparation=2;embedding=none');
    expect(baseline.metrics.abstention.rate).toBe(1);
  });

  it('[evals:corpus-baseline] same: exit 0; worse and better: exit 1 with the list; corpus changed: exit 1', () => {
    const same = compareWithBaseline(baseline, completedRun(baseline.metrics));
    expect(same).toEqual({ kind: 'same', brainChanged: false });
    expect(exitCodeOf(same)).toBe(0);
    expect(formatComparison(same)).toBe('Same as the baseline.');

    const worse = withValue(withValue(baseline.metrics, 'overall.mrr', 0.5), 'staleAhead', baseline.metrics.staleAhead + 1);
    const better = withValue(withValue(worse, 'byCategory.alias.hitAt.1', 1), 'wrongAbstentions', 0);
    const changed = compareWithBaseline(baseline, completedRun(withValue(better, 'overall.questions', 30), { brainVersion: 'preparation=2;embedding=none' }));
    expect(changed).toEqual({
      kind: 'changed',
      brainChanged: true,
      worse: [
        { path: 'overall.mrr', before: baseline.metrics.overall.mrr, after: 0.5 },
        { path: 'staleAhead', before: baseline.metrics.staleAhead, after: baseline.metrics.staleAhead + 1 },
      ],
      better: [
        { path: 'byCategory.alias.hitAt.1', before: baseline.metrics.byCategory.alias.hitAt['1'], after: 1 },
        { path: 'wrongAbstentions', before: baseline.metrics.wrongAbstentions, after: 0 },
      ],
      other: [{ path: 'overall.questions', before: baseline.metrics.overall.questions, after: 30 }],
    });
    expect(exitCodeOf(changed)).toBe(1);
    const text = formatComparison(changed);
    expect(text).toContain('The Brain version changed since the baseline.');
    expect(text).toContain(`Got worse:\n  overall.mrr: ${decimal(baseline.metrics.overall.mrr)} -> 0.5000`);
    expect(text).toContain('Got better:\n  byCategory.alias.hitAt.1: 0.8000 -> 1.0000');
    expect(text).toContain('Changed:\n  overall.questions: 29.0000 -> 30.0000');

    const onlyBetter = compareWithBaseline(baseline, completedRun(withValue(baseline.metrics, 'overall.mrr', 1)));
    expect(formatComparison(onlyBetter)).toBe(`Different from the baseline.\nGot better:\n  overall.mrr: ${decimal(baseline.metrics.overall.mrr)} -> 1.0000`);
    expect(formatComparison(compareWithBaseline(baseline, completedRun(baseline.metrics, { brainVersion: 'another' })))).toBe('The Brain version changed since the baseline.\nSame as the baseline.');

    const corpusChanged = compareWithBaseline(baseline, completedRun(baseline.metrics, { datasetHash: 'f'.repeat(64) }));
    expect(corpusChanged).toEqual({ kind: 'corpus_changed' });
    expect(exitCodeOf(corpusChanged)).toBe(1);
    expect(formatComparison(corpusChanged)).toContain('The corpus changed');
  });

  it('[evals:corpus-baseline] the direction of each number and the metrics tree', () => {
    expect(direction('overall.hitAt.1')).toBe(1);
    expect(direction('abstention.rate')).toBe(1);
    expect(direction('staleAhead')).toBe(-1);
    expect(direction('wrongAbstentions')).toBe(-1);
    expect(direction('byCategory.alias.questions')).toBe(0);
    expect(direction('abstention.total')).toBe(0);
    expect(flattenMetrics({ a: 1, b: { c: 2 } })).toEqual([
      ['a', 1],
      ['b.c', 2],
    ]);
  });

  it('[evals:corpus-baseline] the text report: the categories, the abstention, the counters and the latency', () => {
    const results = [{ id: 'q30', category: 'false_premise' as const, expected: [], avoid: [], returned: ['TASK-1'] }];
    const text = formatRunReport(completedRun(baseline.metrics, { results }));
    expect(text).toContain(`Corpus ${baseline.datasetHash}`);
    expect(text).toContain('Search latency p95: 7 ms');
    expect(text).toMatch(new RegExp(`^overall +29 {2}hit@1,3,5,10 ${decimal(baseline.metrics.overall.hitAt['1'])} `, 'm'));
    for (const category of ['single_source', 'multi_source', 'alias', 'obsolete', 'filtered']) expect(text).toMatch(new RegExp(`^${category} `, 'm'));
    expect(text).toContain('False premise: 7 of 7 abstained (rate 1.0000)');
    expect(text).toContain('Leaked an item: q30');
    expect(text).toContain(`Stale ahead of the expected: ${String(baseline.metrics.staleAhead)}`);
    expect(formatRunReport(completedRun(baseline.metrics, { latencyP95Ms: null }))).toContain('Search latency p95: not measured\n');
    expect(formatRunReport(completedRun(baseline.metrics))).toContain('No false premise leaked an item.');
    expect(decimal(0.5)).toBe('0.5000');
  });

  it('[evals:corpus-baseline] the p95 by position ceil(0.95 × n) in whole milliseconds', () => {
    expect(p95([])).toBeNull();
    expect(p95([3.4])).toBe(3);
    expect(p95(Array.from({ length: 20 }, (_, index) => 20 - index))).toBe(19);
    expect(p95(Array.from({ length: 36 }, (_, index) => index + 1))).toBe(35);
  });
});

describe('[evals:corpus-baseline] the command and the exit codes', () => {
  it('[evals:corpus-baseline] same as the baseline: 0; different: 1; the report is printed before the comparison', async () => {
    const same = cli(completedRun(baseline.metrics));
    expect(await runCli(same.deps)).toBe(0);
    expect(same.printed.at(-1)).toBe('Same as the baseline.');
    expect(same.printed[0]).toContain('Golden set: run run-1');
    const changed = cli(completedRun(withValue(baseline.metrics, 'overall.mrr', 0.1)));
    expect(await runCli(changed.deps)).toBe(1);
    expect(changed.printed.at(-1)).toContain('Got worse:');
  });

  it('[evals:corpus-baseline] --update-baseline rewrites the file and exits 0', async () => {
    const metrics = withValue(baseline.metrics, 'overall.mrr', 0.1);
    const update = cli(completedRun(metrics), ['--', UPDATE_BASELINE_FLAG]);
    expect(await runCli(update.deps)).toBe(0);
    expect(update.written).toEqual([{ datasetHash: baseline.datasetHash, brainVersion: baseline.brainVersion, metrics }]);
    expect(update.printed.at(-1)).toBe('Baseline rewritten.');
  });

  it('[evals:corpus-baseline] a failing environment exits 2; an unknown argument exits 2; a failed run or a missing baseline exits 1', async () => {
    const down = cli(new Error('connect ECONNREFUSED'));
    expect(await runCli(down.deps)).toBe(2);
    expect(down.printed).toEqual(['The environment failed (is Docker running?): Error: connect ECONNREFUSED']);
    const unknown = cli(completedRun(baseline.metrics), ['--fast']);
    expect(await runCli(unknown.deps)).toBe(2);
    expect(unknown.printed[0]).toContain('Unknown argument: --fast');
    const failed = cli({ status: 'failed', runId: 'run-2', datasetHash: baseline.datasetHash, brainVersion: baseline.brainVersion, errorCode: 'index_incomplete' });
    expect(await runCli(failed.deps)).toBe(1);
    expect(failed.printed).toEqual(['Run run-2 failed: index_incomplete.']);
    const missing = cli(completedRun(baseline.metrics), [], new Error('ENOENT'));
    expect(await runCli(missing.deps)).toBe(1);
    expect(missing.printed.at(-1)).toBe(`There is no valid baseline (Error: ENOENT). Run with ${UPDATE_BASELINE_FLAG}.`);
    expect(describeFailure('text')).toBe('text');
    expect(parseArgs([])).toEqual({ updateBaseline: false });
  });
});
