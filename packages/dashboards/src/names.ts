import { METRIC_ATTRIBUTES, METRIC_CATALOG, SPAN_NAMES } from '@physalis/telemetry';
import type { MetricKind, MetricName, SpanName } from '@physalis/telemetry';

interface AutoMetricDefinition {
  readonly kind: MetricKind;
  readonly unit: string;
}

export const AUTO_METRICS = {
  'http.server.request.duration': { kind: 'histogram', unit: 's' },
  'http.client.request.duration': { kind: 'histogram', unit: 's' },
  'db.client.operation.duration': { kind: 'histogram', unit: 's' },
  'db.client.connection.count': { kind: 'up_down_counter', unit: '{connection}' },
  'db.client.connection.pending_requests': { kind: 'up_down_counter', unit: '{request}' },
  'nodejs.eventloop.utilization': { kind: 'observable_gauge', unit: '1' },
  'nodejs.eventloop.delay.p50': { kind: 'observable_gauge', unit: 's' },
  'nodejs.eventloop.delay.p99': { kind: 'observable_gauge', unit: 's' },
  'nodejs.eventloop.delay.max': { kind: 'observable_gauge', unit: 's' },
  'v8js.memory.heap.used': { kind: 'observable_gauge', unit: 'By' },
  'v8js.memory.heap.space.size': { kind: 'observable_gauge', unit: 'By' },
  'v8js.gc.duration': { kind: 'histogram', unit: 's' },
} as const satisfies Record<string, AutoMetricDefinition>;

export type AutoMetricName = keyof typeof AUTO_METRICS;
export type KnownMetric = MetricName | AutoMetricName;

const DEFINITIONS: Record<KnownMetric, AutoMetricDefinition> = { ...METRIC_CATALOG, ...AUTO_METRICS };

type KindOf<N extends KnownMetric> = N extends MetricName ? (typeof METRIC_CATALOG)[N]['kind'] : N extends AutoMetricName ? (typeof AUTO_METRICS)[N]['kind'] : never;
export type HistogramMetric = { [N in KnownMetric]: KindOf<N> extends 'histogram' ? N : never }[KnownMetric];
export type CounterMetric = { [N in KnownMetric]: KindOf<N> extends 'counter' ? N : never }[KnownMetric];
export type GaugeMetric = Exclude<KnownMetric, HistogramMetric | CounterMetric>;

function unitSuffix(unit: string, kind: MetricKind): string {
  if (unit === 's') return 'seconds';
  if (unit === 'By') return 'bytes';
  if (unit === '1' && kind !== 'counter') return 'ratio';
  return '';
}

export function prometheusName(otelName: string, kind: MetricKind, unit: string): string {
  const suffix = unitSuffix(unit, kind);
  let name = otelName.replaceAll('.', '_');
  if (suffix !== '' && !name.endsWith(`_${suffix}`)) name = `${name}_${suffix}`;
  return kind === 'counter' ? `${name}_total` : name;
}

export function metric(name: KnownMetric): string {
  const definition = DEFINITIONS[name];
  return prometheusName(name, definition.kind, definition.unit);
}

export function histogram(name: HistogramMetric): { readonly bucket: string; readonly sum: string; readonly count: string } {
  const base = metric(name);
  return { bucket: `${base}_bucket`, sum: `${base}_sum`, count: `${base}_count` };
}

export const TEMPO_METRICS = {
  spanCalls: 'traces_spanmetrics_calls_total',
  spanLatency: 'traces_spanmetrics_latency',
  serviceGraphRequests: 'traces_service_graph_request_total',
  serviceGraphFailed: 'traces_service_graph_request_failed_total',
  serviceGraphServer: 'traces_service_graph_request_server_seconds',
} as const;

export function knownSeries(): ReadonlySet<string> {
  const names = new Set<string>();
  for (const [name, definition] of Object.entries(DEFINITIONS)) {
    const base = prometheusName(name, definition.kind, definition.unit);
    if (definition.kind === 'histogram') for (const suffix of ['_bucket', '_sum', '_count']) names.add(base + suffix);
    else names.add(base);
  }
  for (const name of Object.values(TEMPO_METRICS)) {
    names.add(name);
    for (const suffix of ['_bucket', '_sum', '_count']) names.add(name + suffix);
  }
  return names;
}

export function label(attribute: string): string {
  return attribute.replaceAll('.', '_');
}

export const RESOURCE_LABELS = ['service_name', 'service_instance_id', 'deployment_environment_name', 'job', 'instance'] as const;
export const TEMPO_LABELS = ['service', 'span_name', 'span_kind', 'status_code', 'client', 'server', 'connection_type'] as const;

export const DB_OPERATION = 'db_operation';
export const DERIVED_LABELS: readonly string[] = [DB_OPERATION];

export function allowedLabels(): ReadonlySet<string> {
  return new Set([...Object.values(METRIC_ATTRIBUTES).map(label), ...RESOURCE_LABELS, ...TEMPO_LABELS, 'le']);
}

export function spanRegex(names: readonly SpanName[]): string {
  return names.map((name) => name.replaceAll('.', '\\\\.')).join('|');
}

export const ALL_SPANS: readonly SpanName[] = Object.values(SPAN_NAMES);

export function spansWithPrefix(...prefixes: readonly string[]): SpanName[] {
  return ALL_SPANS.filter((name) => prefixes.some((prefix) => name.startsWith(prefix))).sort();
}
