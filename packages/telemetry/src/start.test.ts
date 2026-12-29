import { createServer } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { createLogger } from './logger.ts';
import {
  RecordingLogExporter,
  RecordingMetricExporter,
  RecordingSpanExporter,
  StuckLogExporter,
  StuckSpanExporter,
} from './recording-exporters.ts';
import { SPAN_NAMES } from './span-names.ts';
import { createInstrumentations, startTelemetry } from './start.ts';
import type { TelemetryHandle } from './start.ts';
import { withSpan } from './with-span.ts';

const SECRET = 'secret-1a2b3c4d';
const CONTENT = "Meeting about Maria's dismissal";
const base = { workspace_id: 'ws-1', session_id: 'none', feature: 'tasks' };
const UNUSED_ENDPOINT = 'http://127.0.0.1:4318';

const handles: TelemetryHandle[] = [];
const servers: Server[] = [];

afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.shutdown();
  await Promise.all(servers.splice(0).map((server) => closeServer(server)));
});

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => {
      resolve();
    });
    server.closeAllConnections();
  });
}

function begin(options: Parameters<typeof startTelemetry>[0]): TelemetryHandle {
  const handle = startTelemetry(options);
  handles.push(handle);
  return handle;
}

function portOf(server: Server | ReturnType<typeof createTcpServer>): number {
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('server without a port');
  return address.port;
}

interface Received {
  readonly path: string;
  readonly body: string;
}

async function localServer(received: Received[]): Promise<string> {
  const server = createServer((request: IncomingMessage, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      received.push({ path: request.url ?? '', body: Buffer.concat(chunks).toString('utf8') });
      response.setHeader('content-type', 'application/json');
      response.end('{}');
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${String(portOf(server))}`;
}

async function refusedEndpoint(): Promise<string> {
  const server = createTcpServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = portOf(server);
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
  return `http://127.0.0.1:${String(port)}`;
}

function inMemory(extra: Partial<Parameters<typeof startTelemetry>[0]> = {}) {
  const spans = new RecordingSpanExporter();
  const logs = new RecordingLogExporter();
  const handle = begin({
    serviceName: 'test',
    environment: 'test',
    otlpEndpoint: UNUSED_ENDPOINT,
    enabled: true,
    spanExporter: spans,
    logExporter: logs,
    metricExporter: new RecordingMetricExporter(),
    scheduledDelayMillis: 60_000,
    ...extra,
  });
  return { spans, logs, handle };
}

async function emitSpansAndLogs(count: number): Promise<void> {
  const logger = createLogger({ destination: { write: () => undefined } });
  for (let index = 0; index < count; index += 1) {
    await withSpan(SPAN_NAMES.taskRead, base, () => {
      logger.info({ workspace_id: 'ws-1' }, 'read');
    });
  }
}

describe('startTelemetry', () => {
  it('rejects invalid options at startup, with the cause per field', () => {
    expect(() => startTelemetry({ serviceName: '', environment: 'test', otlpEndpoint: UNUSED_ENDPOINT, enabled: true })).toThrow(ZodError);
    expect(() => startTelemetry({ serviceName: 'x', environment: 'test', otlpEndpoint: 'is not a url', enabled: true })).toThrow(/otlpEndpoint/);
  });

  it('when off, exports nothing and the instrumented calls go on normally', async () => {
    const { spans, logs, handle } = inMemory({ enabled: false });

    const result = await withSpan(SPAN_NAMES.taskRead, base, () => 'normal');
    createLogger({ destination: { write: () => undefined } }).info('x');
    await handle.shutdown();

    expect(result).toBe('normal');
    expect(spans.spans).toEqual([]);
    expect(logs.records).toEqual([]);
  });

  it('exports the service and the environment in the resource, without host or process detectors', async () => {
    const { spans, handle } = inMemory({ serviceName: 'physalis-api', environment: 'dev' });

    await withSpan(SPAN_NAMES.taskRead, base, () => 0);
    await handle.shutdown();

    const keys = Object.keys(spans.spans[0]?.resource.attributes ?? {});
    expect(spans.spans[0]?.resource.attributes['service.name']).toBe('physalis-api');
    expect(spans.spans[0]?.resource.attributes['deployment.environment.name']).toBe('dev');
    expect(keys.filter((key) => /^(process|host|os)\./.test(key))).toEqual([]);
  });

  it('[telemetry:flush] shutdown exports what was in the span and log queues', async () => {
    const { spans, logs, handle } = inMemory();
    await emitSpansAndLogs(3);
    expect(spans.spans).toHaveLength(0);
    expect(logs.records).toHaveLength(0);

    await handle.shutdown();

    expect(spans.spans.map((span) => span.name)).toEqual(['task.read', 'task.read', 'task.read']);
    expect(logs.records.map((record) => record.body)).toEqual(['read', 'read', 'read']);
  });

  it('shutdown can be called again without repeating the flush', async () => {
    const { spans, handle } = inMemory();
    await emitSpansAndLogs(2);

    const first = handle.shutdown();
    const second = handle.shutdown();
    await Promise.all([first, second]);

    expect(second).toBe(first);
    expect(spans.spans).toHaveLength(2);
  });

  it('after shutdown, a new start exports only to the new exporters', async () => {
    const first = inMemory();
    await emitSpansAndLogs(1);
    await first.handle.shutdown();

    const second = inMemory();
    await emitSpansAndLogs(2);
    await second.handle.shutdown();

    expect(first.spans.spans).toHaveLength(1);
    expect(second.spans.spans).toHaveLength(2);
  });

  it('[telemetry:bounded-queue] with the span exporter stuck, the queue does not go past the maximum', async () => {
    const stuck = new StuckSpanExporter();
    const handle = begin({
      serviceName: 'test',
      environment: 'test',
      otlpEndpoint: UNUSED_ENDPOINT,
      enabled: true,
      spanExporter: stuck,
      logExporter: new RecordingLogExporter(),
      metricExporter: new RecordingMetricExporter(),
      maxQueueSize: 10,
      maxExportBatchSize: 5,
      scheduledDelayMillis: 10,
      exportTimeoutMillis: 10_000,
      shutdownTimeoutMillis: 5000,
    });

    await emitSpansAndLogs(200);
    await expect.poll(() => stuck.delivered.length, { timeout: 2000 }).toBe(5);
    await emitSpansAndLogs(50);
    stuck.release();
    await handle.shutdown();

    expect(stuck.delivered.length).toBeGreaterThanOrEqual(10);
    expect(stuck.delivered.length).toBeLessThanOrEqual(15);
  });

  it('[telemetry:bounded-queue] with the log exporter stuck, the log queue does not go past the maximum either', async () => {
    const stuck = new StuckLogExporter();
    const handle = begin({
      serviceName: 'test',
      environment: 'test',
      otlpEndpoint: UNUSED_ENDPOINT,
      enabled: true,
      spanExporter: new RecordingSpanExporter(),
      logExporter: stuck,
      metricExporter: new RecordingMetricExporter(),
      maxQueueSize: 10,
      maxExportBatchSize: 5,
      scheduledDelayMillis: 10,
      exportTimeoutMillis: 10_000,
      shutdownTimeoutMillis: 5000,
    });

    await emitSpansAndLogs(200);
    await expect.poll(() => stuck.delivered.length, { timeout: 2000 }).toBe(5);
    await emitSpansAndLogs(50);
    stuck.release();
    await handle.shutdown();

    expect(stuck.delivered.length).toBeGreaterThanOrEqual(10);
    expect(stuck.delivered.length).toBeLessThanOrEqual(15);
  });

  it('exportTimeoutMillis bounds the wait for a batch: an exporter that never answers does not block the next batches', async () => {
    const stuck = new StuckSpanExporter();
    const handle = begin({
      serviceName: 'test',
      environment: 'test',
      otlpEndpoint: UNUSED_ENDPOINT,
      enabled: true,
      spanExporter: stuck,
      logExporter: new RecordingLogExporter(),
      metricExporter: new RecordingMetricExporter(),
      maxQueueSize: 10,
      maxExportBatchSize: 2,
      scheduledDelayMillis: 10,
      exportTimeoutMillis: 100,
      shutdownTimeoutMillis: 5000,
    });

    await emitSpansAndLogs(6);

    await expect.poll(() => stuck.delivered.length, { timeout: 3000 }).toBe(6);
    await handle.shutdown();
    stuck.release();
  });

  it('[telemetry:fail-open] shutdown finishes within the limit with the exporter stuck', async () => {
    const stuck = new StuckSpanExporter();
    const handle = begin({
      serviceName: 'test',
      environment: 'test',
      otlpEndpoint: UNUSED_ENDPOINT,
      enabled: true,
      spanExporter: stuck,
      logExporter: new RecordingLogExporter(),
      exportTimeoutMillis: 10_000,
      shutdownTimeoutMillis: 300,
    });
    await emitSpansAndLogs(3);

    const started = performance.now();
    await handle.shutdown();
    const elapsed = performance.now() - started;

    expect(elapsed).toBeGreaterThanOrEqual(250);
    expect(elapsed).toBeLessThan(3000);
    stuck.release();
  });

  it('[telemetry:fail-open] shutdown does not reject when the exporter fails to close', async () => {
    class FailingSpanExporter extends RecordingSpanExporter {
      override shutdown(): Promise<void> {
        return Promise.reject(new Error(`failure to shut down with ${SECRET}`));
      }
    }
    const { handle } = inMemory({ spanExporter: new FailingSpanExporter() });
    await emitSpansAndLogs(1);

    await expect(handle.shutdown()).resolves.toBeUndefined();
  });

  it('[telemetry:fail-open] with OTLP refusing connections, the calls finish normally, without delay, and shutdown respects the limit', async () => {
    const endpoint = await refusedEndpoint();
    const appPaths: Received[] = [];
    const appUrl = await localServer(appPaths);
    const handle = begin({
      serviceName: 'test',
      environment: 'test',
      otlpEndpoint: endpoint,
      enabled: true,
      scheduledDelayMillis: 10,
      exportTimeoutMillis: 300,
      shutdownTimeoutMillis: 1000,
    });
    const logger = createLogger({ destination: { write: () => undefined } });

    const started = performance.now();
    const results: number[] = [];
    for (let index = 0; index < 100; index += 1) {
      results.push(
        await withSpan(SPAN_NAMES.taskRead, base, async () => {
          logger.info({ workspace_id: 'ws-1' }, 'read');
          const response = await fetch(`${appUrl}/tasks/${String(index)}`);
          return response.status;
        }),
      );
    }
    const callsElapsed = performance.now() - started;
    await new Promise((resolve) => setTimeout(resolve, 150));
    const shutdownStarted = performance.now();
    await handle.shutdown();
    const shutdownElapsed = performance.now() - shutdownStarted;

    expect(results).toEqual(new Array<number>(100).fill(200));
    expect(appPaths).toHaveLength(100);
    expect(callsElapsed).toBeLessThan(10_000);
    expect(shutdownElapsed).toBeLessThan(2500);
  });

  it('[telemetry:no-secrets] a secret and a content seeded into attributes, events, exception, log and URL do not appear in what is exported', async () => {
    const { spans, logs, handle } = inMemory();
    const logger = createLogger({ destination: { write: () => undefined } });

    await withSpan(
      SPAN_NAMES.taskCreate,
      { ...base, 'task.title': CONTENT, 'auth.token': SECRET },
      (span) => {
        span.addEvent('validated', { 'task.description': CONTENT, password: SECRET, 'http.request.method': 'POST' });
        span.setAttribute('url.full', `https://api.local/tasks?token=${SECRET}&q=${encodeURIComponent(CONTENT)}#${SECRET}`);
        span.setAttribute('http.url', `https://maria:${SECRET}@api.local/tasks?q=${CONTENT}`);
        span.setAttribute('http.target', `/tasks?token=${SECRET}`);
        span.recordException(new Error(`${CONTENT} ${SECRET}`));
        logger.info({ password: SECRET, title: CONTENT, workspace_id: 'ws-1', err: new Error(SECRET) }, 'created');
        throw new TypeError(`${CONTENT} ${SECRET}`);
      },
    ).catch(() => undefined);
    await handle.shutdown();

    const exported = JSON.stringify([
      spans.spans.map((span) => [span.name, span.attributes, span.events, span.links, span.status]),
      logs.records.map((record) => [record.body, record.attributes, record.severityText]),
    ]);
    expect(exported).not.toContain(SECRET);
    expect(exported).not.toContain('dismissal');
    expect(exported).not.toContain('Maria');
    const [span] = spans.spans;
    expect(span?.attributes).toMatchObject({
      workspace_id: 'ws-1',
      'url.full': 'https://api.local/tasks',
      'http.url': 'https://api.local/tasks',
      'http.target': '/tasks',
      'error.type': 'TypeError',
    });
    expect(logs.records[0]?.attributes).toEqual({ workspace_id: 'ws-1', 'error.type': 'Error' });
  });

  it('[telemetry:no-secrets] what the OTLP exporter actually sends to the collector has no secret or content either', async () => {
    const received: Received[] = [];
    const endpoint = await localServer(received);
    const handle = begin({
      serviceName: 'test',
      environment: 'test',
      otlpEndpoint: `${endpoint}/`,
      enabled: true,
      scheduledDelayMillis: 60_000,
    });
    const logger = createLogger({ destination: { write: () => undefined } });

    await withSpan(SPAN_NAMES.authLogin, { ...base, email: 'maria@example.com', 'auth.token': SECRET }, (span) => {
      span.setAttribute('url.full', `https://api.local/login?token=${SECRET}`);
      span.recordException(new Error(`${CONTENT} ${SECRET}`));
      logger.warn({ password: SECRET, title: CONTENT, workspace_id: 'ws-1' }, 'login');
    });
    await handle.shutdown();

    expect(received.map((request) => request.path).sort()).toEqual(['/v1/logs', '/v1/metrics', '/v1/traces']);
    const wire = received.map((request) => request.body).join('\n');
    expect(wire).toContain('ws-1');
    expect(wire).toContain('https://api.local/login');
    for (const forbidden of [SECRET, CONTENT, 'dismissal', 'maria@example.com']) {
      expect(wire).not.toContain(forbidden);
    }
  });
});

describe('instrumentations', () => {
  it('turns on only http, undici, pg and the runtime metrics, without the auto-instrumentations meta-package', () => {
    const instrumentations = createInstrumentations();

    expect(instrumentations.map((instrumentation) => instrumentation.instrumentationName)).toEqual([
      '@opentelemetry/instrumentation-http',
      '@opentelemetry/instrumentation-undici',
      '@opentelemetry/instrumentation-pg',
      '@opentelemetry/instrumentation-runtime-node',
    ]);
    for (const instrumentation of instrumentations) instrumentation.disable();
  });

  it('fetch becomes a client span with the URL without a query string', async () => {
    const { spans, handle } = inMemory();
    const server = await localServer([]);

    await withSpan(SPAN_NAMES.taskRead, base, async () => {
      const response = await fetch(`${server}/tasks/42?token=${SECRET}&q=${encodeURIComponent(CONTENT)}`);
      await response.text();
    });
    await handle.shutdown();

    const client = spans.spans.find((span) => span.name !== 'task.read');
    expect(client?.attributes).toMatchObject({
      'http.request.method': 'GET',
      'http.response.status_code': 200,
      'url.full': `${server}/tasks/42`,
      'url.path': '/tasks/42',
      'url.scheme': 'http',
      'server.address': '127.0.0.1',
    });
    expect(client?.attributes).not.toHaveProperty('url.query');
    expect(JSON.stringify(client?.attributes)).not.toContain(SECRET);
    expect(client?.parentSpanContext?.spanId).toBe(spans.spans.find((span) => span.name === 'task.read')?.spanContext().spanId);
  });
});
