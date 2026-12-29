import { METRIC_ATTRIBUTES, METRIC_NAMES, meter } from '@physalis/telemetry';

export type JobMetricOutcome = 'ok' | 'retry' | 'failed' | 'dead' | 'discarded';

export function recordJobAttempt(queue: string, outcome: JobMetricOutcome, seconds: number): void {
  const labels = { [METRIC_ATTRIBUTES.queue]: queue, [METRIC_ATTRIBUTES.outcome]: outcome };
  meter().add(METRIC_NAMES.queueJobs, 1, labels);
  meter().record(METRIC_NAMES.queueJobDuration, seconds, labels);
}
