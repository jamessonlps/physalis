import { Baseline, compareWithBaseline, exitCodeOf } from './compare.ts';
import type { RunOutcome } from './outcome.ts';
import { formatComparison, formatRunReport } from './report.ts';

export const UPDATE_BASELINE_FLAG = '--update-baseline';

export interface CliDeps {
  readonly args: readonly string[];
  readonly execute: () => Promise<RunOutcome>;
  readonly readBaseline: () => unknown;
  readonly writeBaseline: (baseline: Baseline) => void;
  readonly print: (text: string) => void;
}

export function parseArgs(args: readonly string[]): { readonly updateBaseline: boolean } | { readonly unknown: string } {
  const unknown = args.find((arg) => arg !== UPDATE_BASELINE_FLAG && arg !== '--');
  if (unknown !== undefined) return { unknown };
  return { updateBaseline: args.includes(UPDATE_BASELINE_FLAG) };
}

export function describeFailure(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

export async function runCli(deps: CliDeps): Promise<0 | 1 | 2> {
  const args = parseArgs(deps.args);
  if ('unknown' in args) {
    deps.print(`Unknown argument: ${args.unknown}. Use ${UPDATE_BASELINE_FLAG} or nothing.`);
    return 2;
  }
  let outcome: RunOutcome;
  try {
    outcome = await deps.execute();
  } catch (error) {
    deps.print(`The environment failed (is Docker running?): ${describeFailure(error)}`);
    return 2;
  }
  if (outcome.status === 'failed') {
    deps.print(`Run ${outcome.runId} failed: ${outcome.errorCode}.`);
    return 1;
  }
  deps.print(formatRunReport(outcome));
  const current: Baseline = { datasetHash: outcome.datasetHash, brainVersion: outcome.brainVersion, metrics: outcome.metrics };
  if (args.updateBaseline) {
    deps.writeBaseline(current);
    deps.print('Baseline rewritten.');
    return 0;
  }
  let baseline: Baseline;
  try {
    baseline = Baseline.parse(deps.readBaseline());
  } catch (error) {
    deps.print(`There is no valid baseline (${describeFailure(error)}). Run with ${UPDATE_BASELINE_FLAG}.`);
    return 1;
  }
  const comparison = compareWithBaseline(baseline, current);
  deps.print(formatComparison(comparison));
  return exitCodeOf(comparison);
}
