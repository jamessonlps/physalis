import type { EvalMetrics } from '@physalis/contracts';
import type { QuestionResult } from './metrics.ts';

export interface RunIdentity {
  readonly datasetHash: string;
  readonly brainVersion: string;
}

export interface CompletedRun extends RunIdentity {
  readonly status: 'completed';
  readonly runId: string;
  readonly metrics: EvalMetrics;
  readonly results: readonly QuestionResult[];
  readonly latencyP95Ms: number | null;
  readonly refs: ReadonlyMap<string, string>;
}

export interface FailedRun extends RunIdentity {
  readonly status: 'failed';
  readonly runId: string;
  readonly errorCode: string;
}

export type RunOutcome = CompletedRun | FailedRun;
