import { histogram, metric, spansWithPrefix } from '../names.ts';
import type { SpanName } from '@physalis/telemetry';
import { ANY_IS_BAD, bigNumber, delta, quantile, series } from '../kit.ts';
import type { DashboardSpec } from '../kit.ts';
import { L, UIDS, depth, link, spanRate, spans, spanTable } from '../shared.ts';

const JOBS = metric('physalis.queue.jobs');
const JOB_DURATION = histogram('physalis.queue.job.duration');

export const WORKER_SPANS: readonly SpanName[] = [
  ...spansWithPrefix('index.', 'link.', 'extract.'),
  'reminder.dispatch',
  'notification.cleanup',
  'file.cleanup',
  'import.retry_run',
  'job.run',
];

export const workerQueues: DashboardSpec = {
  uid: UIDS.worker,
  title: 'Worker and queues',
  description: 'Jobs by queue and outcome, duration, depth and dead letter, and the worker operations (indexing, links, extraction, reminders) from the trace metrics.',
  rows: [
    {
      title: 'Now',
      cells: [
        bigNumber({
          title: 'Waiting by queue',
          description: 'Jobs created or waiting for a new attempt in each queue.',
          unit: 'none',
          queries: [{ expr: `${depth('created|retry')} > 0`, legend: '{{physalis_queue}}', instant: true }],
          noValue: 'No job waiting',
          showName: true,
          w: 8,
          h: 7,
        }),
        bigNumber({
          title: 'Dead letter by queue',
          description: 'Jobs in the dead letter of each queue (they exhausted their attempts or had an invalid payload). Any one needs attention: see the worker logs.',
          unit: 'none',
          queries: [{ expr: `${depth('dead')} > 0`, legend: '{{physalis_queue}}', instant: true }],
          steps: ANY_IS_BAD,
          noValue: 'No job in the dead letter',
          showName: true,
          links: [link.logs],
          w: 8,
          h: 7,
        }),
        bigNumber({
          title: 'Running',
          description: 'Jobs running right now, across all queues.',
          unit: 'none',
          queries: [{ expr: `sum(${depth('active')})`, legend: 'running' }],
          sparkline: true,
          w: 4,
          h: 7,
        }),
        bigNumber({
          title: 'Failures in the interval',
          description: 'Attempts that failed for good (failed) or went straight to the dead letter (dead) in the chosen interval.',
          unit: 'none',
          queries: [{ expr: `sum(${delta(JOBS, '', '$__range', `${L.outcome}=~"failed|dead"`)}) or vector(0)`, legend: 'failures', instant: true }],
          steps: ANY_IS_BAD,
          links: [link.logs],
          w: 4,
          h: 7,
        }),
      ],
    },
    {
      title: 'Jobs',
      cells: [
        series({
          title: 'Jobs by queue and outcome',
          description: 'Job attempts in each interval: ok, new attempt (retry), failure (failed), dead letter (dead) or discarded for being late (discarded).',
          unit: 'none',
          queries: [{ expr: delta(JOBS, `${L.queue}, ${L.outcome}`, '$__interval'), legend: '{{physalis_queue}} · {{physalis_outcome}}' }],
          bars: true,
          interval: '1m',
          legendTable: true,
          noValue: 'No job',
          w: 12,
          h: 9,
        }),
        series({
          title: 'p95 duration by queue',
          description: '95% of the attempts of each queue finished within this time.',
          unit: 's',
          queries: [{ expr: quantile(0.95, JOB_DURATION.bucket, L.queue), legend: '{{physalis_queue}}', exemplar: true }],
          legendTable: true,
          noValue: 'No job',
          w: 12,
          h: 9,
        }),
        series({
          title: 'Depth over time',
          description: 'Jobs waiting (created or on a new attempt) by queue. A queue that only grows means a stopped or slow worker.',
          unit: 'none',
          queries: [{ expr: depth('created|retry'), legend: '{{physalis_queue}}' }],
          legendTable: true,
          w: 12,
          h: 9,
        }),
        series({
          title: 'Worker operations',
          description: 'Operations per second of the worker (indexing, links, extraction, reminders, cleanups), from the metrics Tempo derives from the traces.',
          unit: 'ops',
          queries: [{ expr: spanRate('span_name', 'service="physalis-worker"', spans(WORKER_SPANS)), legend: '{{span_name}}' }],
          legendTable: true,
          noValue: 'No worker operation',
          w: 12,
          h: 9,
        }),
      ],
    },
    {
      title: 'Worker operations as a table',
      collapsed: true,
      cells: [
        spanTable({
          title: 'Worker operations in the interval',
          description: 'Calls, error share and p95 of each worker operation. Click a row to see its traces.',
          filters: ['service="physalis-worker"', spans(WORKER_SPANS)],
          w: 24,
          h: 10,
        }),
      ],
    },
  ],
};
