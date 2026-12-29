import { histogram, label, metric, spanRegex, TEMPO_METRICS } from './names.ts';
import { delta, explore, grid, quantile, rate, sel, shortService, toDashboard, tsel } from './kit.ts';
import type { Cell, Link } from './kit.ts';
import type { SpanName } from '@physalis/telemetry';

export const UIDS = {
  overview: 'physalis-overview',
  api: 'physalis-api-http',
  ai: 'physalis-brain-ai',
  worker: 'physalis-worker-queues',
  database: 'physalis-database',
  runtime: 'physalis-runtime',
  realtime: 'physalis-realtime',
  mcp: 'physalis-mcp',
  backup: 'physalis-backup',
  operations: 'physalis-operations',
  logs: 'physalis-logs',
} as const;

export const L = {
  queue: label('physalis.queue'),
  queueState: label('physalis.queue.state'),
  outcome: label('physalis.outcome'),
  trigger: label('physalis.trigger'),
  tool: label('physalis.tool'),
  feature: label('physalis.feature'),
  provider: label('gen_ai.provider.name'),
  model: label('gen_ai.request.model'),
  operation: label('gen_ai.operation.name'),
  tokenType: label('gen_ai.token.type'),
  errorType: label('error.type'),
  route: label('http.route'),
  status: label('http.response.status_code'),
  method: label('http.request.method'),
  period: label('physalis.budget.period'),
  providerKind: label('physalis.provider.kind'),
  degraded: label('physalis.search.degraded'),
  dbOperation: label('db.operation.name'),
  serverAddress: label('server.address'),
  gcType: label('v8js.gc.type'),
  heapSpace: label('v8js.heap.space.name'),
  authMethod: label('physalis.auth.method'),
  connectionState: label('db.client.connection.state'),
} as const;

export const API_HTTP = ['service_name="physalis-api"', `${L.route}!~"/health/.*|/events"`] as const;

export const HTTP = histogram('http.server.request.duration');

export function namedRoute(expr: string): string {
  return `label_replace(${expr}, "${L.route}", "(no route: /mcp and 404)", "${L.route}", "")`;
}

export const httpRate = rate(HTTP.count, '', ...API_HTTP);
export const http5xxRatio = `(sum(rate(${HTTP.count}${sel(...API_HTTP, `${L.status}=~"5.."`)}[$__rate_interval])) or vector(0)) / sum(rate(${HTTP.count}${sel(...API_HTTP)}[$__rate_interval]))`;
export const httpP95 = quantile(0.95, HTTP.bucket, '', ...API_HTTP);

export const HTTP_CLASSES = ['2', '3', '4', '5'] as const;
export function httpClassRate(digit: (typeof HTTP_CLASSES)[number]): string {
  return `sum(rate(${HTTP.count}${sel(...API_HTTP, `${L.status}=~"${digit}.."`)}[$__rate_interval]))`;
}

const MEMORY = metric('process.memory.usage');
export const servicesUp = shortService(
  `max by (service_name) (present_over_time(${MEMORY}${sel()}[5m])) or (max by (service_name) (present_over_time(${MEMORY}${sel()}[24h])) * 0)`,
);

export function memoryBy(...filters: readonly string[]): string {
  return shortService(`max by (service_name) (${MEMORY}${sel(...filters)})`);
}

export const API_MEMORY_IDLE = 175 * 1024 * 1024;
export const API_MEMORY_LOADED = 190 * 1024 * 1024;

const DEPTH = metric('physalis.queue.depth');
export function depth(states: string, by: string = L.queue, ...filters: readonly string[]): string {
  return `sum by (${by}) (max by (${L.queue}, ${L.queueState}) (${DEPTH}${sel(`${L.queueState}=~"${states}"`, ...filters)}))`;
}

const LAST_BACKUP = metric('physalis.backup.last_success');
export const backupAge = `time() - max(${LAST_BACKUP}${sel()})`;
export const BACKUP_LATE = 26 * 3600;

const COST = metric('physalis.ai.cost');
const LIMIT = metric('physalis.ai.budget.limit');
export function spendVsDailyLimit(window: string): string {
  const limit = `max by (${L.provider}) (${LIMIT}${sel(`${L.period}="day"`)})`;
  return `(${delta(COST, L.provider, window)} or ${limit} * 0) / ${limit}`;
}

export function spendUsd(window: string, by = ''): string {
  return `${delta(COST, by, window)} / 1000000`;
}

export const EVENT_LOOP_LIMIT = 0.5;
export const SSE = metric('physalis.events.streams');
export const sseOpen = `max(${SSE}${sel()}) or vector(0)`;

export const link = {
  overview: toDashboard('Overview', UIDS.overview),
  api: toDashboard('API and HTTP', UIDS.api),
  ai: toDashboard('Brain and AI', UIDS.ai),
  worker: toDashboard('Worker and queues', UIDS.worker),
  database: toDashboard('Database', UIDS.database),
  runtime: toDashboard('Node runtime', UIDS.runtime),
  realtime: toDashboard('Real time and collaboration', UIDS.realtime),
  mcp: toDashboard('MCP and agents', UIDS.mcp),
  backup: toDashboard('Backup and operations', UIDS.backup),
  operations: toDashboard('Core operations', UIDS.operations),
  logs: toDashboard('Logs', UIDS.logs),
} as const satisfies Record<string, Link>;

const CALLS = TEMPO_METRICS.spanCalls;
const SPAN_BUCKET = `${TEMPO_METRICS.spanLatency}_bucket`;
export const SPAN_ERROR = 'status_code="STATUS_CODE_ERROR"';

export function spanRate(by: string, ...filters: readonly string[]): string {
  return `sum by (${by}) (rate(${CALLS}${tsel(...filters)}[$__rate_interval]))`;
}

export function spanCount(by: string, window: string, ...filters: readonly string[]): string {
  return `round(sum by (${by}) (increase(${CALLS}${tsel(...filters)}[${window}])))`;
}

export function spanQuantile(q: number, by: string, window: string, ...filters: readonly string[]): string {
  return `histogram_quantile(${String(q)}, sum by (le, ${by}) (rate(${SPAN_BUCKET}${tsel(...filters)}[${window}])))`;
}

export function spans(names: readonly SpanName[]): string {
  return `span_name=~"${spanRegex(names)}"`;
}

export const TRACES_OF_ROW: Link = explore('See the traces of this operation', 'tempo', '{name="${__data.fields.Operation}"}');

export function spanTable(spec: { readonly title: string; readonly description: string; readonly filters: readonly string[]; readonly w: number; readonly h: number; readonly sortBy?: string }): Cell {
  const by = 'service, span_name';
  const calls = `sum by (${by}) (increase(${CALLS}${tsel(...spec.filters)}[$__range]))`;
  const errors = `(sum by (${by}) (increase(${CALLS}${tsel(...spec.filters, SPAN_ERROR)}[$__range])) or ${calls} * 0) / ${calls}`;
  return grid({
    title: spec.title,
    description: spec.description,
    unit: 'none',
    queries: [
      { expr: `round(${calls})`, instant: true, table: true },
      { expr: errors, instant: true, table: true },
      { expr: spanQuantile(0.95, by, '$__range', ...spec.filters), instant: true, table: true },
    ],
    columns: [
      { field: 'service', title: 'Service' },
      { field: 'span_name', title: 'Operation' },
      { field: 'Value #A', title: 'Calls', unit: 'none', decimals: 0 },
      { field: 'Value #B', title: 'With errors', unit: 'percentunit', decimals: 1, steps: [{ value: null, color: 'text' }, { value: 0.001, color: 'red' }] },
      { field: 'Value #C', title: 'p95', unit: 's' },
    ],
    sortBy: spec.sortBy ?? 'Calls',
    dataLinks: [TRACES_OF_ROW],
    w: spec.w,
    h: spec.h,
  });
}
