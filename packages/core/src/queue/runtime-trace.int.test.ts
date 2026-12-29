import { ItemJobPayload, JOB_PAYLOAD_VERSION, WorkspaceId } from '@physalis/contracts';
import { createLogger, currentTraceContext, NO_SESSION, SPAN_NAMES, startTelemetry, withSpan } from '@physalis/telemetry';
import type { TraceContextIds } from '@physalis/telemetry';
import { openTestDb, waitFor, type TestDb } from '@physalis/testing';
import { InMemorySpanExporter, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { randomBytes, randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createJobQueue } from './job-queue.ts';
import { QUEUE_SCHEMA } from './definition.ts';
import type { QueueDefinition } from './definition.ts';
import { createJobHandler } from './handler.ts';
import { installQueueSchema } from './install.ts';
import { openQueueRuntime } from './runtime.ts';

function startRecording() {
  const exporter = new InMemorySpanExporter();
  const success = new InMemorySpanExporter();
  const handle = startTelemetry({
    serviceName: 'test',
    environment: 'test',
    otlpEndpoint: 'http://127.0.0.1:4318',
    enabled: true,
    spanExporter: exporter,
    logExporter: {
      export: (_records, done) => {
        success.export([], done);
      },
      shutdown: () => Promise.resolve(),
      forceFlush: () => Promise.resolve(),
    },
    scheduledDelayMillis: 100,
  });
  return {
    async finish(count: number): Promise<ReadableSpan[]> {
      const jobSpans = (): ReadableSpan[] => exporter.getFinishedSpans().filter((span) => span.name === 'job.run');
      await waitFor(() => jobSpans().length >= count, { timeoutMs: 10_000, description: 'the job.run spans get exported' });
      const spans = jobSpans();
      await handle.shutdown();
      return spans;
    },
  };
}

function recordingLogger() {
  const lines: Record<string, unknown>[] = [];
  const log = createLogger({
    destination: {
      write: (line) => {
        const parsed: unknown = JSON.parse(line);
        lines.push(z.record(z.string(), z.unknown()).parse(parsed));
      },
    },
  });
  return { log, lines };
}

let testDb: TestDb;
let producer: PgBoss;
const toStop: { stop: (options?: { timeoutMs?: number }) => Promise<void> }[] = [];

beforeAll(async () => {
  testDb = await openTestDb();
  producer = new PgBoss({ connectionString: testDb.connectionString, schema: QUEUE_SCHEMA, migrate: false, supervise: false, schedule: false, registerInstance: false, max: 2 });
  producer.on('error', () => undefined);
  await producer.start();
});

afterAll(async () => {
  for (const runtime of toStop) await runtime.stop({ timeoutMs: 1000 });
  await producer.stop({ graceful: false, close: true });
  await testDb.dispose();
});

function definition(prefix: string, options: NonNullable<QueueDefinition['options']>): QueueDefinition<ItemJobPayload> {
  return { name: `${prefix}-${randomUUID()}`, payload: ItemJobPayload, options };
}

function item(): ItemJobPayload {
  return { version: JOB_PAYLOAD_VERSION, workspaceId: WorkspaceId.parse(randomUUID()), itemId: randomUUID(), revision: 1 };
}

async function enqueue(queue: QueueDefinition<ItemJobPayload>, payload: ItemJobPayload): Promise<string> {
  const jobs = createJobQueue(producer);
  const id = await testDb.db.transaction(async (tx) => jobs.enqueueInTransaction(tx, queue, payload));
  if (id === null) throw new Error('the job was not stored');
  return id;
}

async function jobRows(name: string) {
  const result = await testDb.pool.query<{ id: string; state: string; retry_count: number; data: unknown; output: unknown }>(
    `SELECT id, state, retry_count, data, output FROM ${QUEUE_SCHEMA}.job WHERE name = $1 ORDER BY created_on, id`,
    [name],
  );
  return result.rows;
}

describe('[worker:trace-linked] trace of each job', () => {
  it('[worker:trace-linked] the job enqueued inside a span runs in a job.run of another trace, linked to the span of whoever enqueued it, and the handler log carries the job trace', async () => {
    const recording = startRecording();
    const { log, lines } = recordingLogger();
    const queue = definition('proof-trace', { retryDelay: 1 });
    await installQueueSchema(testDb.connectionString, [queue]);
    const payload = item();
    const runtime = openQueueRuntime(testDb.connectionString, {
      queues: [queue],
      handlers: [
        createJobHandler(queue, {
          isStale: () => Promise.resolve(false),
          handle: (_payload, ctx) => {
            ctx.log.info({ job_queue: ctx.queue }, 'handler running');
            return Promise.resolve();
          },
        }),
      ],
      pollingIntervalSeconds: 0.5,
      log,
    });
    toStop.push(runtime);
    await runtime.start();
    let producerContext: TraceContextIds | undefined;

    const jobId = await withSpan(SPAN_NAMES.taskCreate, { workspace_id: payload.workspaceId, session_id: NO_SESSION, feature: 'tasks' }, async () => {
      producerContext = currentTraceContext();
      return enqueue(queue, payload);
    });

    await waitFor(async () => (await jobRows(queue.name))[0]?.state === 'completed', { timeoutMs: 20_000, description: 'the job runs' });
    await runtime.stop({ timeoutMs: 5000 });
    const [span] = await recording.finish(1);
    expect(producerContext).toBeDefined();
    expect((await jobRows(queue.name))[0]?.data).toEqual({ ...payload, traceId: producerContext?.traceId, spanId: producerContext?.spanId });
    expect(span?.name).toBe('job.run');
    expect(span?.spanContext().traceId).not.toBe(producerContext?.traceId);
    expect(span?.parentSpanContext).toBeUndefined();
    expect(span?.links.map((link) => [link.context.traceId, link.context.spanId])).toEqual([[producerContext?.traceId, producerContext?.spanId]]);
    expect(span?.attributes).toEqual({
      workspace_id: payload.workspaceId,
      session_id: 'none',
      feature: 'jobs',
      'job.queue': queue.name,
      'job.attempt': 1,
      'job.outcome': 'completed',
    });
    expect(JSON.stringify(span?.attributes)).not.toContain(jobId);
    const handlerLine = lines.find((line) => line['msg'] === 'handler running');
    expect(handlerLine).toMatchObject({ trace_id: span?.spanContext().traceId, span_id: span?.spanContext().spanId, job_queue: queue.name });
  });
});

describe('[core:stale-job-discarded] job that no longer makes sense', () => {
  it('[core:stale-job-discarded] with isStale true, the handler does not run, the job ends completed and the span carries job.outcome discarded', async () => {
    const recording = startRecording();
    const { log } = recordingLogger();
    const queue = definition('proof-delayed', { retryDelay: 1 });
    await installQueueSchema(testDb.connectionString, [queue]);
    let calls = 0;
    const runtime = openQueueRuntime(testDb.connectionString, {
      queues: [queue],
      handlers: [
        createJobHandler(queue, {
          isStale: () => Promise.resolve(true),
          handle: () => {
            calls += 1;
            return Promise.resolve();
          },
        }),
      ],
      pollingIntervalSeconds: 0.5,
      log,
    });
    toStop.push(runtime);
    await runtime.start();

    await enqueue(queue, item());

    await waitFor(async () => (await jobRows(queue.name))[0]?.state === 'completed', { timeoutMs: 20_000, description: 'the delayed job finishes' });
    await runtime.stop({ timeoutMs: 5000 });
    const [span] = await recording.finish(1);
    expect(calls).toBe(0);
    expect(await jobRows(queue.name)).toMatchObject([{ state: 'completed', retry_count: 0, output: { discarded: true } }]);
    expect(span?.attributes['job.outcome']).toBe('discarded');
  });
});

describe('[worker:retry-and-dead-letter] retry with backoff and dead letter', () => {
  it('[worker:retry-and-dead-letter] the handler that always fails runs retryLimit + 1 times with the backoff wait, and the job dies in the dead letter with the payload, leaking no content', async () => {
    const recording = startRecording();
    const { log, lines } = recordingLogger();
    const queue = definition('proof-retry', { retryLimit: 2, retryDelay: 1, retryBackoff: true, retryDelayMax: 3 });
    await installQueueSchema(testDb.connectionString, [queue]);
    const secret = `secret-${randomBytes(8).toString('hex')}`;
    const startedAt: number[] = [];
    const runtime = openQueueRuntime(testDb.connectionString, {
      queues: [queue],
      handlers: [
        createJobHandler(queue, {
          handle: () => {
            startedAt.push(Date.now());
            return Promise.reject(new Error(`failure with ${secret}`));
          },
        }),
      ],
      pollingIntervalSeconds: 0.5,
      log,
    });
    toStop.push(runtime);
    await runtime.start();
    const payload = item();

    await enqueue(queue, payload);

    const dead = `${queue.name}.dead`;
    await waitFor(async () => (await jobRows(dead)).length === 1, { timeoutMs: 40_000, description: 'the job reaches the dead letter' });
    expect(startedAt).toHaveLength(3);
    expect((startedAt[1] ?? 0) - (startedAt[0] ?? 0)).toBeGreaterThanOrEqual(900);
    expect((startedAt[2] ?? 0) - (startedAt[1] ?? 0)).toBeGreaterThanOrEqual(1900);
    const [original] = await jobRows(queue.name);
    expect(original).toMatchObject({ state: 'failed', retry_count: 2, data: payload });
    expect(await jobRows(dead)).toMatchObject([{ data: payload }]);
    const [summary] = await runtime.deadLetterSummary();
    expect(summary).toMatchObject({ queue: queue.name, count: 1 });
    expect(summary?.oldestAgeSeconds).toBeGreaterThanOrEqual(0);

    await runtime.stop({ timeoutMs: 5000 });
    const spans = await recording.finish(3);
    const attempts = spans.map((span) => [span.attributes['job.attempt'], span.attributes['job.outcome']]).sort();
    expect(attempts).toEqual([[1, 'retry'], [2, 'retry'], [3, 'dead_letter']]);
    const last = spans.find((span) => span.attributes['job.attempt'] === 3);
    const deadLines = lines.filter((line) => line['msg'] === 'job moved to the dead letter');
    expect(deadLines).toEqual([
      expect.objectContaining({ level: 'error', msg: 'job moved to the dead letter', job_queue: queue.name, job_attempt: 3, reason: 'handler_failed', trace_id: last?.spanContext().traceId }),
    ]);
    expect(JSON.stringify([lines, original?.output, spans.map((span) => [span.attributes, span.events, span.status])])).not.toContain(secret);
    expect(JSON.stringify([lines, original?.output])).not.toContain(payload.itemId);
    expect(original?.output).toEqual({ error_type: 'Error' });
  }, 60_000);
});
