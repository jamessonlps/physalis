import { createCoreFixture, openTestDb, waitFor, type CoreFixture, type TestDb } from '@physalis/testing';
import { items, links } from '@physalis/db';
import { startTelemetry } from '@physalis/telemetry';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCore } from '../../../create-core.ts';
import { openJobBindings, type JobBindings } from '../../../composition/job-bindings.ts';
import type { JobLog } from '../../../queue/index.ts';
import { QUEUES } from '../../../queue/index.ts';
import { openQueueRuntime, type QueueRuntime } from '../../../queue/index.ts';

let testDb: TestDb;
let bindings: JobBindings;
let fx: CoreFixture;
const running: QueueRuntime[] = [];
const key = () => `k-${randomUUID()}`;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  bindings = openJobBindings(testDb.connectionString);
});

afterAll(async () => {
  await bindings.close();
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the worker links');
});

afterEach(async () => {
  while (running.length > 0) await running.pop()?.stop({ timeoutMs: 5000 });
});

function collectingLog(): JobLog & { readonly lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const write = (level: string) => (fields: Record<string, unknown>, message: string) => {
    lines.push({ level, message, ...fields });
  };
  return { lines, info: write('info'), warn: write('warn'), error: write('error') };
}

const onlyLink = (entry: { readonly queue: string }) => entry.queue === 'link';

function start(log: JobLog, tickEverySeconds = 3600): QueueRuntime {
  const runtime = openQueueRuntime(testDb.connectionString, {
    queues: QUEUES,
    handlers: bindings.handlers.filter(onlyLink),
    ticks: bindings.ticks.filter(onlyLink),
    tickEverySeconds,
    pollingIntervalSeconds: 0.5,
    log,
  });
  running.push(runtime);
  return runtime;
}

async function extractedTraceIds(fromItemId: string): Promise<string[]> {
  const rows = await testDb.db
    .select({ traceId: links.traceId })
    .from(links)
    .where(and(eq(links.workspaceId, fx.workspaceId), eq(links.fromItemId, fromItemId), eq(links.category, 'extracted')));
  return rows.map((row) => row.traceId ?? '');
}

describe('[core:link-job-in-runtime] the link job through the real runtime', () => {
  it('[core:link-job-in-runtime] the tick enqueues the workspace, the handler extracts, and the link\'s trace_id is the one from the link.extract span', async () => {
    const exporter = new InMemorySpanExporter();
    const done = new InMemorySpanExporter();
    const telemetry = startTelemetry({
      serviceName: 'test',
      environment: 'test',
      otlpEndpoint: 'http://127.0.0.1:4318',
      enabled: true,
      spanExporter: exporter,
      logExporter: {
        export: (_records, callback) => {
          done.export([], callback);
        },
        shutdown: () => Promise.resolve(),
        forceFlush: () => Promise.resolve(),
      },
      scheduledDelayMillis: 100,
    });
    const core = createCore(testDb.db);
    const target = (await core.createTask(fx.ctx, { listId: fx.listId, title: 'Target' }, key())).response;
    const origin = (await core.createTask(fx.ctx, { listId: fx.listId, title: 'Source', descriptionMd: `Depends on ${target.ref}` }, key())).response;

    await start(collectingLog()).start();
    await waitFor(async () => (await extractedTraceIds(origin.id)).length === 1, { timeoutMs: 20_000, description: 'the handler extracting the link' });

    const [traceId] = await extractedTraceIds(origin.id);
    const ownSweep = (span: { name: string; attributes: Record<string, unknown> }) => span.name === 'link.sweep' && span.attributes['workspace_id'] === fx.workspaceId;
    await waitFor(() => exporter.getFinishedSpans().some(ownSweep), { timeoutMs: 10_000, description: 'the span of the workspace sweep to be exported' });
    const spans = exporter.getFinishedSpans();
    await telemetry.shutdown();

    const sweep = spans.find(ownSweep);
    expect(sweep?.spanContext().traceId).toBe(traceId);
    expect(sweep?.attributes['link.stale_count']).toBe(2);
    const extractions = spans.filter((span) => span.name === 'link.extract' && span.spanContext().traceId === traceId);
    expect(extractions.map((span) => span.attributes['link.outcome']).sort()).toEqual(['published', 'unchanged']);
    expect(spans.some((span) => span.name === 'job.run' && span.spanContext().traceId === traceId && span.parentSpanContext === undefined)).toBe(true);
    expect(await testDb.db.select({ id: items.id }).from(items).where(eq(items.id, target.id))).toHaveLength(1);
  }, 60_000);

  it('[core:link-job-in-runtime] the tick repeats the round: the item edited later gets the new link without a new start', async () => {
    const core = createCore(testDb.db);
    const [first, second] = [(await core.createTask(fx.ctx, { listId: fx.listId, title: 'First' }, key())).response, (await core.createTask(fx.ctx, { listId: fx.listId, title: 'Second' }, key())).response];
    const origin = (await core.createTask(fx.ctx, { listId: fx.listId, title: 'Source', descriptionMd: first.ref }, key())).response;
    const log = collectingLog();
    await start(log, 1).start();
    await waitFor(async () => (await extractedTraceIds(origin.id)).length === 1, { timeoutMs: 20_000, description: 'the first extraction' });

    await core.updateTask(fx.ctx, { taskId: origin.id, expectedRevision: origin.revision, changes: { descriptionMd: `${first.ref} ${second.ref}` } }, key());
    await waitFor(async () => (await extractedTraceIds(origin.id)).length === 2, { timeoutMs: 20_000, description: 'the next tick to extract the edit' });
    expect(log.lines.filter((line) => line['level'] !== 'info')).toEqual([]);
  }, 60_000);
});
