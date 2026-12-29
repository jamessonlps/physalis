import { METRIC_NAMES } from '@physalis/telemetry';
import { describe, expect, it } from 'vitest';
import { ALL_SPANS, histogram, knownSeries, label, metric, prometheusName, spanRegex, spansWithPrefix, TEMPO_METRICS } from './names.ts';

describe('[dashboards:prometheus-name] the name Prometheus gives each OpenTelemetry metric', () => {
  it('[dashboards:prometheus-name] histogram in seconds: dots become _ and _seconds is added (with _bucket, _sum and _count)', () => {
    expect(prometheusName('http.server.request.duration', 'histogram', 's')).toBe('http_server_request_duration_seconds');
    expect(histogram('physalis.queue.job.duration')).toEqual({
      bucket: 'physalis_queue_job_duration_seconds_bucket',
      sum: 'physalis_queue_job_duration_seconds_sum',
      count: 'physalis_queue_job_duration_seconds_count',
    });
  });

  it('[dashboards:prometheus-name] a counter gets _total; a unit in braces does not become a suffix; a counter in seconds gets both', () => {
    expect(metric(METRIC_NAMES.queueJobs)).toBe('physalis_queue_jobs_total');
    expect(metric(METRIC_NAMES.aiCost)).toBe('physalis_ai_cost_total');
    expect(prometheusName('nodejs.eventloop.time', 'counter', 's')).toBe('nodejs_eventloop_time_seconds_total');
    expect(prometheusName('x.calls', 'counter', '1')).toBe('x_calls_total');
  });

  it('[dashboards:prometheus-name] a gauge in bytes gets _bytes; up-down and a gauge without a unit get no suffix; a ratio gets _ratio', () => {
    expect(metric(METRIC_NAMES.processMemoryUsage)).toBe('process_memory_usage_bytes');
    expect(metric(METRIC_NAMES.backupSize)).toBe('physalis_backup_size_bytes');
    expect(metric(METRIC_NAMES.eventsStreams)).toBe('physalis_events_streams');
    expect(metric(METRIC_NAMES.queueDepth)).toBe('physalis_queue_depth');
    expect(metric('nodejs.eventloop.utilization')).toBe('nodejs_eventloop_utilization_ratio');
  });

  it('[dashboards:prometheus-name] a dotted name and a suffix already in the name are not repeated', () => {
    expect(metric(METRIC_NAMES.backupLastSuccess)).toBe('physalis_backup_last_success_seconds');
    expect(prometheusName('db.client.connection.count', 'up_down_counter', '{connection}')).toBe('db_client_connection_count');
    expect(prometheusName('x.wait_seconds', 'gauge', 's')).toBe('x_wait_seconds');
    expect(label('gen_ai.provider.name')).toBe('gen_ai_provider_name');
  });

  it('[dashboards:prometheus-name] the names checked live in the otel-lgtm Prometheus (22/11/2026) are among the known series', () => {
    const live = [
      'http_server_request_duration_seconds_bucket',
      'http_client_request_duration_seconds_count',
      'db_client_operation_duration_seconds_bucket',
      'physalis_ai_budget_limit',
      'physalis_auth_logins_total',
      'physalis_backup_duration_seconds_bucket',
      'physalis_backup_last_success_seconds',
      'physalis_backup_runs_total',
      'physalis_backup_size_bytes',
      'physalis_events_streams',
      'physalis_mcp_rate_limited_total',
      'physalis_mcp_tool_calls_total',
      'physalis_queue_depth',
      'physalis_queue_job_duration_seconds_sum',
      'physalis_queue_jobs_total',
      'physalis_search_requests_total',
      'nodejs_eventloop_delay_p99_seconds',
      'nodejs_eventloop_utilization_ratio',
      'process_memory_usage_bytes',
      'v8js_gc_duration_seconds_bucket',
      'v8js_memory_heap_used_bytes',
      'traces_spanmetrics_calls_total',
      'traces_spanmetrics_latency_bucket',
      'traces_service_graph_request_total',
    ];
    const known = knownSeries();
    expect(live.filter((name) => !known.has(name))).toEqual([]);
    expect(known.has('physalis_queue_jobs')).toBe(false);
    expect(known.has(`${TEMPO_METRICS.spanLatency}_bucket`)).toBe(true);
  });
});

describe('span names', () => {
  it('the regex escapes the dot and the prefixes come from SPAN_NAMES, in order', () => {
    expect(spanRegex(['index.publish', 'link.sweep'])).toBe('index\\\\.publish|link\\\\.sweep');
    expect(spansWithPrefix('index.')).toEqual(['index.publish', 'index.sweep']);
    expect(ALL_SPANS).toContain('task.create');
  });
});
