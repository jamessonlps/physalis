import { JobPayloadBase } from '@physalis/contracts';
import { ATTRIBUTES, NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import type { JobResult, JobWithMetadata } from 'pg-boss';
import { errorTypeOf } from '../shared/persistence/index.ts';
import { recordJobAttempt, type JobMetricOutcome } from './job-metrics.ts';
import type { JobContext, JobExecution, JobHandler, JobLog } from './handler.ts';

const FEATURE = 'jobs';
const UNKNOWN_WORKSPACE = 'unknown';

const METRIC_OUTCOME = { done: 'ok', discarded: 'discarded', invalid: 'dead' } as const satisfies Record<JobExecution, JobMetricOutcome>;
const OUTCOME = { done: 'completed', discarded: 'discarded', invalid: 'dead_letter' } as const satisfies Record<JobExecution, string>;

export async function runJob(handler: JobHandler, job: JobWithMetadata<unknown>, log: JobLog): Promise<JobResult> {
  const attempt = job.retryCount + 1;
  const lastAttempt = job.retryCount >= job.retryLimit;
  const base = JobPayloadBase.safeParse(job.data);
  const producer =
    base.success && base.data.traceId !== undefined && base.data.spanId !== undefined
      ? { traceId: base.data.traceId, spanId: base.data.spanId }
      : undefined;
  const ctx: JobContext = { jobId: job.id, queue: job.name, attempt, lastAttempt, signal: job.signal, log };
  const started = performance.now();
  const seconds = (): number => (performance.now() - started) / 1000;
  const deadLetterLog = (reason: string): void => {
    log.error({ job_queue: job.name, job_attempt: attempt, reason }, 'job moved to the dead letter');
  };

  try {
    const execution = await withSpan(
      SPAN_NAMES.jobRun,
      {
        workspace_id: base.success ? base.data.workspaceId : UNKNOWN_WORKSPACE,
        session_id: NO_SESSION,
        feature: FEATURE,
        [ATTRIBUTES.jobQueue]: job.name,
        [ATTRIBUTES.jobAttempt]: attempt,
      },
      async (span) => {
        try {
          const result = await handler.execute(job.data, ctx);
          span.setAttribute(ATTRIBUTES.jobOutcome, OUTCOME[result]);
          if (result === 'invalid') deadLetterLog('invalid_payload');
          return result;
        } catch (error) {
          span.setAttribute(ATTRIBUTES.jobOutcome, lastAttempt ? 'dead_letter' : 'retry');
          if (lastAttempt) deadLetterLog('handler_failed');
          throw error;
        }
      },
      { root: true, links: producer === undefined ? [] : [producer] },
    );
    recordJobAttempt(job.name, METRIC_OUTCOME[execution], seconds());
    if (execution === 'invalid') return { id: job.id, status: 'deadletter', output: { reason: 'invalid_payload' } };
    if (execution === 'discarded') return { id: job.id, status: 'completed', output: { discarded: true } };
    return { id: job.id, status: 'completed' };
  } catch (error) {
    recordJobAttempt(job.name, lastAttempt ? 'failed' : 'retry', seconds());
    return { id: job.id, status: 'failed', output: { error_type: errorTypeOf(error) } };
  }
}
