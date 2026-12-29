import { context, metrics, ROOT_CONTEXT, trace } from '@opentelemetry/api';
import { RPCType, setRPCMetadata } from '@opentelemetry/core';
import type { RPCMetadata } from '@opentelemetry/core';
import { MeterProvider } from '@opentelemetry/sdk-metrics';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { ZodError } from 'zod';
import { telemetryOptionsSchema } from './options.ts';
import { ALLOWED_METRIC_ATTRIBUTES } from './metric-attributes.ts';
import { isMetricName, METRIC_CATALOG, METRIC_NAMES } from './metric-names.ts';
import type { MetricNameOf } from './metric-names.ts';
import { setHttpRoute } from './http-route.ts';
import { meter } from './metrics.ts';
import { RecordingLogExporter, RecordingMetricExporter, RecordingSpanExporter } from './recording-exporters.ts';
import { DEFAULT_METRIC_EXPORT_INTERVAL_MILLIS, metricIntervalFromEnv, startTelemetry } from './start.ts';
import type { TelemetryHandle } from './start.ts';
import { installMetrics } from './testing.ts';

const SECRET = 'secret-1a2b3c4d';
const TITLE = "Meeting about Maria's dismissal";
const UNUSED_ENDPOINT = 'http://127.0.0.1:4318';

const handles: TelemetryHandle[] = [];
const servers: Server[] = [];

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const handle of handles.splice(0)) await handle.shutdown();
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((done) => {
          server.close(() => {
            done();
          });
          server.closeAllConnections();
        }),
    ),
  );
});

function begin(options: Partial<Parameters<typeof startTelemetry>[0]> = {}) {
  const exporter = new RecordingMetricExporter();
  const handle = startTelemetry({
    serviceName: 'physalis-test',
    environment: 'test',
    otlpEndpoint: UNUSED_ENDPOINT,
    enabled: true,
    metricExporter: exporter,
    spanExporter: new RecordingSpanExporter(),
    logExporter: new RecordingLogExporter(),
    ...options,
  });
  handles.push(handle);
  return { exporter, handle };
}

interface Received {
  readonly path: string;
  readonly body: string;
}

async function collector(received: Received[]): Promise<string> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      received.push({ path: request.url ?? '', body: Buffer.concat(chunks).toString('utf8') });
      response.setHeader('content-type', 'application/json');
      response.end('{}');
    });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('collector without a port');
  return `http://127.0.0.1:${String(address.port)}`;
}

describe('metrics: the SDK', () => {
  it('[telemetry:metrics-sdk] the MeterProvider exists only with telemetry on; when off, the instruments are the noop ones of the API', async () => {
    const off = begin({ enabled: false });
    expect(metrics.getMeterProvider()).not.toBeInstanceOf(MeterProvider);
    let reads = 0;
    meter().add(METRIC_NAMES.chatAnswers, 1, { 'physalis.outcome': 'done' });
    meter().observe(METRIC_NAMES.processMemoryUsage, () => {
      reads += 1;
      return [];
    });
    await off.handle.flushMetrics();
    await off.handle.shutdown();
    expect(off.exporter.exports).toEqual([]);
    expect(reads).toBe(0);

    const on = begin();
    expect(metrics.getMeterProvider()).toBeInstanceOf(MeterProvider);
    meter().add(METRIC_NAMES.chatAnswers, 1, { 'physalis.outcome': 'done' });
    await on.handle.flushMetrics();
    expect(on.exporter.points(METRIC_NAMES.chatAnswers)).toEqual([{ attributes: { 'physalis.outcome': 'done' }, value: 1 }]);
  });

  it('[telemetry:metrics-sdk] an instrument requested before startTelemetry does not stay noop: the cache is per provider', async () => {
    meter().add(METRIC_NAMES.chatAnswers, 1);
    const { exporter, handle } = begin();

    meter().add(METRIC_NAMES.chatAnswers, 2);
    await handle.flushMetrics();

    expect(exporter.points(METRIC_NAMES.chatAnswers)).toEqual([{ attributes: {}, value: 2 }]);
  });

  it('[telemetry:metrics-sdk] the OTLP exporter goes to the same endpoint and with the same service as the traces, at /v1/metrics', async () => {
    const received: Received[] = [];
    const endpoint = await collector(received);
    const handle = startTelemetry({ serviceName: 'physalis-api', environment: 'dev', otlpEndpoint: `${endpoint}/`, enabled: true, scheduledDelayMillis: 60_000 });
    handles.push(handle);

    meter().add(METRIC_NAMES.chatAnswers, 1, { 'physalis.outcome': 'done' });
    await handle.flushMetrics();
    trace.getTracer('test').startActiveSpan('span', (span) => {
      span.end();
    });
    await handle.shutdown();

    const metricsExport = received.find((item) => item.path === '/v1/metrics');
    const traceExport = received.find((item) => item.path === '/v1/traces');
    expect(metricsExport?.body).toContain('physalis.chat.answers');
    for (const item of [metricsExport, traceExport]) {
      expect(item?.body).toContain('"stringValue":"physalis-api"');
      expect(item?.body).toContain('"stringValue":"dev"');
    }
    expect(metricsExport?.body).toContain('"aggregationTemporality":2');
  });

  it('[telemetry:metrics-sdk] the interval is 30 s and OTEL_METRIC_EXPORT_INTERVAL applies when set', async () => {
    expect(DEFAULT_METRIC_EXPORT_INTERVAL_MILLIS).toBe(30_000);
    expect(metricIntervalFromEnv(undefined)).toBe(30_000);
    expect(metricIntervalFromEnv('5000')).toBe(5000);
    for (const invalid of ['', 'abc', '0', '-5', '1.5']) expect(metricIntervalFromEnv(invalid)).toBe(30_000);

    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const standard = begin();
    meter().add(METRIC_NAMES.chatAnswers, 1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(standard.exporter.exports).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(standard.exporter.exports).toHaveLength(1);
    await standard.handle.shutdown();

    vi.stubEnv('OTEL_METRIC_EXPORT_INTERVAL', '5000');
    const byEnv = begin();
    await vi.advanceTimersByTimeAsync(5000);
    expect(byEnv.exporter.exports).toHaveLength(1);
    await byEnv.handle.shutdown();

    const byOption = begin({ metricExportIntervalMillis: 1000 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(byOption.exporter.exports).toHaveLength(1);
  });

  it('[telemetry:metrics-sdk] each process carries its own anonymous service.instance.id, so two processes of the same service do not mix their cumulative series', async () => {
    const first = begin();
    await first.handle.flushMetrics();
    await first.handle.shutdown();
    const second = begin();
    await second.handle.flushMetrics();

    const ids = [first, second].map((started) => started.exporter.exports[0]?.resource.attributes['service.instance.id']);
    expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(ids[1]).toMatch(/^[0-9a-f]{8}-/);
    expect(ids[0]).not.toBe(ids[1]);
    expect(Object.keys(first.exporter.exports[0]?.resource.attributes ?? {}).filter((key) => /^(host|process|os)\./.test(key))).toEqual([]);
  });

  it('[telemetry:metrics-sdk] shutdown exports what is left, and flushMetrics exports right away', async () => {
    const { exporter, handle } = begin({ metricExportIntervalMillis: 600_000 });

    meter().add(METRIC_NAMES.chatAnswers, 3, { 'physalis.outcome': 'failed' });
    expect(exporter.exports).toHaveLength(0);
    await handle.flushMetrics();
    expect(exporter.points(METRIC_NAMES.chatAnswers)[0]?.value).toBe(3);

    meter().add(METRIC_NAMES.chatAnswers, 4, { 'physalis.outcome': 'failed' });
    await handle.shutdown();
    expect(exporter.points(METRIC_NAMES.chatAnswers)[0]?.value).toBe(7);
  });

  it('[telemetry:metrics-sdk] rejects a metrics exporter that is not an exporter', () => {
    const invalid = telemetryOptionsSchema.safeParse({ serviceName: 'x', environment: 'test', otlpEndpoint: UNUSED_ENDPOINT, enabled: true, metricExporter: { export: () => undefined } });
    expect(invalid.error).toBeInstanceOf(ZodError);
    expect(invalid.error?.issues[0]?.message).toContain('invalid metrics exporter');
  });
});

describe('metrics: the catalog', () => {
  it('[telemetry:metrics-catalog] only a METRIC_NAMES name creates an instrument, and each one is born with the unit, description and type from the catalog', async () => {
    const { exporter, handle } = begin();
    const registration = meter().observe(METRIC_NAMES.queueDepth, () => [{ value: 2, attributes: { 'physalis.queue': 'link', 'physalis.queue.state': 'created' } }]);
    meter().add(METRIC_NAMES.queueJobs, 1, { 'physalis.queue': 'link', 'physalis.outcome': 'ok' });
    meter().add(METRIC_NAMES.eventsStreams, 1);
    meter().record(METRIC_NAMES.queueJobDuration, 0.2, { 'physalis.queue': 'link', 'physalis.outcome': 'ok' });
    meter().set(METRIC_NAMES.backupSize, 512, { 'physalis.trigger': 'manual' });
    meter().set(METRIC_NAMES.backupSize, 1024, { 'physalis.trigger': 'manual' });
    meter().add(METRIC_NAMES.eventsStreams, 1);
    meter().record(METRIC_NAMES.queueJobDuration, 0.3, { 'physalis.queue': 'link', 'physalis.outcome': 'ok' });
    await handle.flushMetrics();
    expect(exporter.points(METRIC_NAMES.backupSize)).toEqual([{ attributes: { 'physalis.trigger': 'manual' }, value: 1024 }]);
    expect(exporter.points(METRIC_NAMES.eventsStreams)[0]?.value).toBe(2);

    const exported = exporter.exports.at(-1)?.scopeMetrics.flatMap((scope) => scope.metrics.filter((metric) => isMetricName(metric.descriptor.name))) ?? [];
    expect(exported.map((metric) => metric.descriptor.name).sort()).toEqual(
      [METRIC_NAMES.backupSize, METRIC_NAMES.eventsStreams, METRIC_NAMES.processMemoryUsage, METRIC_NAMES.queueDepth, METRIC_NAMES.queueJobDuration, METRIC_NAMES.queueJobs].sort(),
    );
    for (const metric of exported) {
      const { name } = metric.descriptor;
      if (!isMetricName(name)) throw new Error('unreachable: the filter only lets catalog names through');
      expect(metric.descriptor.unit).toBe(METRIC_CATALOG[name].unit);
      expect(metric.descriptor.description).toBe(METRIC_CATALOG[name].description);
    }
    const histogram = exporter.exports.at(-1)?.scopeMetrics.flatMap((scope) => scope.metrics).find((metric) => metric.descriptor.name === METRIC_NAMES.queueJobDuration);
    expect(histogram?.dataPoints[0]?.value).toMatchObject({ buckets: { boundaries: [...METRIC_CATALOG[METRIC_NAMES.queueJobDuration].buckets] } });

    let reads = 0;
    const counted = meter().observe(METRIC_NAMES.backupLastSuccess, () => {
      reads += 1;
      return [{ value: 1 }];
    });
    await handle.flushMetrics();
    expect(reads).toBe(1);
    counted.stop();
    registration.stop();
    await handle.flushMetrics();
    expect(reads).toBe(1);
    expect(isMetricName('physalis.made-up')).toBe(false);
    expect(isMetricName(METRIC_NAMES.chatAnswers)).toBe(true);
  });

  it('[telemetry:metrics-catalog] each name has a catalog entry, with a Portuguese description and labels from the allowed list', () => {
    for (const name of Object.values(METRIC_NAMES)) {
      const definition = METRIC_CATALOG[name];
      expect(definition.description.length).toBeGreaterThan(10);
      expect(definition.unit.length).toBeGreaterThan(0);
      for (const attribute of definition.attributes) expect(ALLOWED_METRIC_ATTRIBUTES.has(attribute)).toBe(true);
      expect(name === 'process.memory.usage' || name.startsWith('gen_ai.client.') || name.startsWith('physalis.')).toBe(true);
      if (definition.kind === 'histogram') expect(definition.buckets.length).toBeGreaterThan(3);
    }
    expect(Object.keys(METRIC_CATALOG).sort()).toEqual(Object.values(METRIC_NAMES).sort());
  });

  it('[telemetry:metrics-catalog] each meter() function accepts only the names of its own type', () => {
    expectTypeOf<Parameters<ReturnType<typeof meter>['add']>[0]>().toEqualTypeOf<MetricNameOf<'counter' | 'up_down_counter'>>();
    expectTypeOf<Parameters<ReturnType<typeof meter>['record']>[0]>().toEqualTypeOf<MetricNameOf<'histogram'>>();
    expectTypeOf<Parameters<ReturnType<typeof meter>['set']>[0]>().toEqualTypeOf<MetricNameOf<'gauge'>>();
    expectTypeOf<Parameters<ReturnType<typeof meter>['observe']>[0]>().toEqualTypeOf<MetricNameOf<'observable_gauge'>>();
    expectTypeOf<MetricNameOf<'counter'>>().toEqualTypeOf<typeof METRIC_NAMES.chatAnswers | typeof METRIC_NAMES.chatToolCalls | typeof METRIC_NAMES.searchRequests | typeof METRIC_NAMES.mcpToolCalls | typeof METRIC_NAMES.mcpRateLimited | typeof METRIC_NAMES.authLogins | typeof METRIC_NAMES.queueJobs | typeof METRIC_NAMES.collabDocOps | typeof METRIC_NAMES.backupRuns | typeof METRIC_NAMES.aiCost>();
  });
});

describe('metrics: the test exporter', () => {
  it('[telemetry:metrics-sdk] with no export, the test exporter has no name and no series', () => {
    const exporter = new RecordingMetricExporter();

    expect(exporter.names()).toEqual([]);
    expect(exporter.points(METRIC_NAMES.chatAnswers)).toEqual([]);
  });
});

describe('metrics: the allowed attribute list', () => {
  it('[telemetry:metrics-allowlist] an attribute outside the list is dropped from the app instrument, and workspace_id and a title never reach the exporter', async () => {
    const received: Received[] = [];
    const endpoint = await collector(received);
    const handle = startTelemetry({ serviceName: 'physalis-api', environment: 'dev', otlpEndpoint: endpoint, enabled: true });
    handles.push(handle);

    meter().add(METRIC_NAMES.chatAnswers, 1, {
      'physalis.outcome': 'done',
      workspace_id: '019a0000-0000-7000-8000-000000001001',
      session_id: 'session-1',
      title: TITLE,
      email: 'maria@example.com',
      'url.path': `/tasks/${SECRET}`,
    });
    await handle.shutdown();

    const body = received.filter((item) => item.path === '/v1/metrics').map((item) => item.body).join('\n');
    expect(body).toContain('physalis.outcome');
    for (const leaked of ['workspace_id', 'session_id', TITLE, 'maria@example.com', SECRET, '019a0000-0000-7000-8000-000000001001']) expect(body).not.toContain(leaked);
  });

  it('[telemetry:metrics-allowlist] the cut also applies to an automatic instrument (the one from the instrumentations) that the app did not create', async () => {
    const { exporter, handle } = begin();
    const automatic = metrics.getMeter('@opentelemetry/instrumentation-http').createHistogram('http.server.request.duration', { unit: 's' });

    automatic.record(0.1, { 'http.route': '/workspaces/{workspaceId}/tasks', 'http.request.method': 'GET', 'http.response.status_code': 200, 'url.path': `/workspaces/ws-1/tasks?q=${SECRET}`, 'user_agent.original': SECRET, 'client.address': '10.0.0.7', workspace_id: 'ws-1' });
    await handle.flushMetrics();

    expect(exporter.points('http.server.request.duration')).toEqual([
      { attributes: { 'http.route': '/workspaces/{workspaceId}/tasks', 'http.request.method': 'GET', 'http.response.status_code': 200 }, count: 1, sum: 0.1 },
    ]);
  });

  it('[telemetry:metrics-allowlist] the list has no id nor free text, and the cut is the same as in the test helper', async () => {
    for (const forbidden of ['workspace_id', 'session_id', 'url.path', 'url.full', 'client.address', 'user_agent.original', 'task.title', 'user.email', 'db.query.text']) {
      expect(ALLOWED_METRIC_ATTRIBUTES.has(forbidden)).toBe(false);
    }
    const installed = installMetrics();
    meter().add(METRIC_NAMES.mcpToolCalls, 2, { 'physalis.tool': 'search', 'physalis.outcome': 'ok', workspace_id: 'ws-1', title: TITLE });
    const snapshot = await installed.collect();
    expect(snapshot.points(METRIC_NAMES.mcpToolCalls)).toEqual([{ attributes: { 'physalis.tool': 'search', 'physalis.outcome': 'ok' }, value: 2 }]);
    expect(snapshot.names()).toEqual([METRIC_NAMES.mcpToolCalls]);
    expect(snapshot.total(METRIC_NAMES.mcpToolCalls, { 'physalis.tool': 'search' })).toBe(2);
    expect(snapshot.total(METRIC_NAMES.mcpToolCalls, { 'physalis.tool': 'another' })).toBe(0);
    expect(snapshot.total('physalis.not.measured')).toBe(0);

    installed.reset();
    expect((await installed.collect()).names()).toEqual([]);
    await installed.dispose();
    expect(metrics.getMeterProvider()).not.toBeInstanceOf(MeterProvider);
  });
});

describe('metrics: the Node runtime', () => {
  it('[telemetry:metrics-runtime] the event loop, heap and resident memory metrics show up after a collection', async () => {
    const { exporter, handle } = begin();

    await handle.flushMetrics();

    expect(exporter.names()).toEqual(
      expect.arrayContaining([
        'nodejs.eventloop.utilization',
        'nodejs.eventloop.time',
        'v8js.memory.heap.used',
        'v8js.memory.heap.space.size',
        METRIC_NAMES.processMemoryUsage,
      ]),
    );
    const rss = exporter.points(METRIC_NAMES.processMemoryUsage);
    expect(rss).toHaveLength(1);
    expect(rss[0]?.value).toBeGreaterThan(10 * 1024 * 1024);
    expect(exporter.points('v8js.memory.heap.used').map((point) => point.attributes['v8js.heap.space.name'])).toContain('old_space');
  });
});

describe('http.route', () => {
  it('[telemetry:metrics-http-route] setHttpRoute writes the template into the RPCMetadata of the instrumented request and does nothing outside it', () => {
    begin();
    const span = trace.wrapSpanContext({ traceId: '0'.repeat(31) + '1', spanId: '0'.repeat(15) + '1', traceFlags: 1 });
    const metadata: RPCMetadata = { type: RPCType.HTTP, span };

    context.with(setRPCMetadata(ROOT_CONTEXT, metadata), () => {
      setHttpRoute('/workspaces/{workspaceId}/tasks');
    });
    expect(metadata.route).toBe('/workspaces/{workspaceId}/tasks');
    expect(() => {
      setHttpRoute('/outside');
    }).not.toThrow();
  });
});
