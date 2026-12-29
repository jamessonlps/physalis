import { QueryBuilder, RuleBuilder } from '@grafana/grafana-foundation-sdk/alerting';
import type { Rule } from '@grafana/grafana-foundation-sdk/alerting';
import { TypeThresholdBuilder } from '@grafana/grafana-foundation-sdk/expr';
import { DataqueryBuilder } from '@grafana/grafana-foundation-sdk/prometheus';
import { DASHBOARDS } from './catalog.ts';
import { metric } from './names.ts';
import { ENV, PROMETHEUS, buildDashboard, delta } from './kit.ts';
import { API_HTTP, API_MEMORY_IDLE, BACKUP_LATE, EVENT_LOOP_LIMIT, HTTP, L, UIDS } from './shared.ts';

const BY_ENV = 'deployment_environment_name';

function plain(expr: string): string {
  return expr.replaceAll(`${ENV}, `, '').replaceAll(`{${ENV}}`, '');
}

interface AlertSpec {
  readonly uid: string;
  readonly title: string;
  readonly summary: string;
  readonly action: string;
  readonly expr: string;
  readonly above: number;
  readonly for: string;
  readonly noData: 'OK' | 'NoData';
  readonly dashboard: string;
  readonly panel: string;
  readonly severity: 'high' | 'medium';
}

const MEMORY = metric('process.memory.usage');
const DEPTH = metric('physalis.queue.depth');
const RUNS = metric('physalis.backup.runs');
const LAST_BACKUP = metric('physalis.backup.last_success');
const COST = metric('physalis.ai.cost');
const LIMIT = metric('physalis.ai.budget.limit');
const DELAY_P99 = metric('nodejs.eventloop.delay.p99');

const http5m = (...filters: readonly string[]): string => `sum by (${BY_ENV}) (increase(${HTTP.count}{${[...API_HTTP, ...filters].join(', ')}}[5m]))`;

export const ALERTS: readonly AlertSpec[] = [
  {
    uid: 'physalis-backup-late',
    title: 'Backup late',
    summary: 'The last successful backup finished more than 26 hours ago.',
    action: 'Run pnpm run prod:status and pnpm run prod:backup; see the ops logs on the Logs dashboard. No data means there has been no backup yet or the scheduler is not sending metrics.',
    expr: `time() - max by (${BY_ENV}) (${LAST_BACKUP})`,
    above: BACKUP_LATE,
    for: '5m',
    noData: 'NoData',
    dashboard: UIDS.backup,
    panel: 'Last backup',
    severity: 'high',
  },
  {
    uid: 'physalis-backup-failed',
    title: 'Backup failed',
    summary: 'At least one backup failed in the last 24 hours.',
    action: 'See the error in pnpm run prod:status and in the ops logs (Logs dashboard, ops service); fix the destination or the key and run pnpm run prod:backup.',
    expr: plain(delta(RUNS, `${BY_ENV}, ${L.trigger}`, '24h', `${L.outcome}="failed"`)),
    above: 0,
    for: '0s',
    noData: 'OK',
    dashboard: UIDS.backup,
    panel: 'Failures in 24 h',
    severity: 'high',
  },
  {
    uid: 'physalis-5xx-errors',
    title: '5xx errors',
    summary: 'More than 2% of the API requests ended in 5xx for 10 minutes (with at least 20 requests in 5 minutes).',
    action: 'Open the API and HTTP dashboard: the "Routes with the most errors" table shows the route, and "Latest API errors" leads to the trace of the request.',
    expr: `((${http5m(`${L.status}=~"5.."`)}) or ${http5m()} * 0) / ${http5m()} and ${http5m()} >= 20`,
    above: 0.02,
    for: '10m',
    noData: 'OK',
    dashboard: UIDS.api,
    panel: '5xx errors',
    severity: 'high',
  },
  {
    uid: 'physalis-dead-letter',
    title: 'Dead letter',
    summary: 'A queue has jobs in the dead letter.',
    action: 'The Worker and queues dashboard shows which queue, and the worker logs show the error of the job. What to do next is in docs/en/observability.md, the dead letter section.',
    expr: `sum by (${BY_ENV}, ${L.queue}) (max by (${BY_ENV}, ${L.queue}, ${L.queueState}) (${DEPTH}{${L.queueState}="dead"}))`,
    above: 0,
    for: '1m',
    noData: 'OK',
    dashboard: UIDS.worker,
    panel: 'Dead letter by queue',
    severity: 'medium',
  },
  {
    uid: 'physalis-service-gone',
    title: 'Service gone',
    summary: 'A service that sent metrics in the last 24 hours has been silent for 5 minutes.',
    action: 'Run pnpm run prod:status (or docker compose ps) and see the service logs (pnpm run prod:logs -- <service>). A one-off ops command that finished also leaves ops silent when the scheduler is not running.',
    expr: `group by (${BY_ENV}, service_name) (present_over_time(${MEMORY}[24h])) unless group by (${BY_ENV}, service_name) (${MEMORY})`,
    above: 0,
    for: '0s',
    noData: 'OK',
    dashboard: UIDS.overview,
    panel: 'Services',
    severity: 'high',
  },
  {
    uid: 'physalis-ai-spend',
    title: 'AI spend',
    summary: "A provider's AI spend over the last 24 hours passed 80% of its daily limit.",
    action: 'The Brain and AI dashboard shows which feature and model spend. When the limit is reached, new calls to that provider are refused until the day rolls over; to change the limit, use AI_LIMIT_<PROVIDER>_USD or AI_DAILY_LIMIT_USD.',
    expr: `${plain(delta(COST, `${BY_ENV}, ${L.provider}`, '24h'))} / max by (${BY_ENV}, ${L.provider}) (${LIMIT}{${L.period}="day"})`,
    above: 0.8,
    for: '0s',
    noData: 'OK',
    dashboard: UIDS.ai,
    panel: 'Spend today against the daily limit',
    severity: 'medium',
  },
  {
    uid: 'physalis-api-memory',
    title: 'API memory',
    summary: 'The API resident memory passed 175 MiB (the idle ceiling) for 15 minutes.',
    action: 'Check on the Node runtime dashboard whether the heap keeps growing without going back down (a leak) or it was just load. Restarting the API relieves it; the cause is investigated with pnpm run measure:memory in dev.',
    expr: `max by (${BY_ENV}) (${MEMORY}{service_name="physalis-api"})`,
    above: API_MEMORY_IDLE,
    for: '15m',
    noData: 'OK',
    dashboard: UIDS.runtime,
    panel: 'API resident memory',
    severity: 'medium',
  },
  {
    uid: 'physalis-event-loop',
    title: 'Event loop',
    summary: 'The p99 event loop delay of a service passed 500 ms for 5 minutes.',
    action: 'The process is stuck in synchronous work. The Node runtime dashboard shows which service, and Core operations shows the slowest operations at the same time.',
    expr: `max by (${BY_ENV}, service_name) (${DELAY_P99})`,
    above: EVENT_LOOP_LIMIT,
    for: '5m',
    noData: 'OK',
    dashboard: UIDS.runtime,
    panel: 'Event loop delay (p99)',
    severity: 'high',
  },
];

export const ALERT_FOLDER = 'Physalis';
export const ALERT_GROUP = 'Physalis';

export function panelId(uid: string, title: string): number {
  const spec = DASHBOARDS.find((candidate) => candidate.uid === uid);
  const panels = spec === undefined ? [] : buildDashboard(spec).panels;
  const panel = panels.flatMap((item) => (item.type === 'row' && 'panels' in item ? [item, ...item.panels] : [item])).find((item) => item.title === title);
  if (panel?.id === undefined) throw new Error(`dashboard ${uid} has no panel ${title}`);
  return panel.id;
}

function buildRule(spec: AlertSpec): Rule {
  return new RuleBuilder(spec.title)
    .uid(spec.uid)
    .condition('B')
    .withQuery(
      new QueryBuilder('A')
        .datasourceUid(PROMETHEUS.uid)
        .relativeTimeRange({ from: 600, to: 0 })
        .model(new DataqueryBuilder().datasource(PROMETHEUS).refId('A').expr(spec.expr).instant().legendFormat('__auto')),
    )
    .withQuery(
      new QueryBuilder('B')
        .datasourceUid('__expr__')
        .model(
          new TypeThresholdBuilder()
            .refId('B')
            .datasource({ type: '__expr__', uid: '__expr__' })
            .expression('A')
            .conditions([{ evaluator: { type: 'gt', params: [spec.above] } }]),
        ),
    )
    .forDuration(spec.for)
    .noDataState(spec.noData)
    .execErrState('Error')
    .annotations({
      summary: spec.summary,
      description: spec.action,
      __dashboardUid__: spec.dashboard,
      __panelId__: String(panelId(spec.dashboard, spec.panel)),
    })
    .labels({ origin: 'physalis', severity: spec.severity })
    .isPaused(false)
    .build();
}

export function alertProvisioning(): unknown {
  return {
    apiVersion: 1,
    groups: [
      {
        orgId: 1,
        name: ALERT_GROUP,
        folder: ALERT_FOLDER,
        interval: '1m',
        rules: ALERTS.map((spec) => {
          const rule = buildRule(spec);
          return {
            uid: rule.uid,
            title: rule.title,
            condition: rule.condition,
            data: rule.data,
            noDataState: rule.noDataState,
            execErrState: rule.execErrState,
            for: rule.for,
            annotations: rule.annotations,
            labels: rule.labels,
            isPaused: rule.isPaused,
          };
        }),
      },
    ],
  };
}
