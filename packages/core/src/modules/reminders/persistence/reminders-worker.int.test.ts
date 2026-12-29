import { JOB_PAYLOAD_VERSION, WorkspaceId, type JobPayloadBase } from '@physalis/contracts';
import { reminders } from '@physalis/db';
import { createLogger, startTelemetry } from '@physalis/telemetry';
import { createCoreFixture, createTaskViaCore, insertReminderRow, openTestDb, waitFor, type CoreFixture, type TestDb } from '@physalis/testing';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { createCore } from '../../../create-core.ts';
import { openJobBindings, type JobBindings } from '../../../composition/job-bindings.ts';
import { QUEUE_SCHEMA } from '../../../queue/index.ts';
import type { JobLog } from '../../../queue/index.ts';
import { QUEUES } from '../../../queue/index.ts';
import { openQueueRuntime, type QueueRuntime } from '../../../queue/index.ts';
import type { QueueTick } from '../../../queue/index.ts';

const NOW = new Date('2026-11-15T12:00:00.000Z');
const MINUTE = 60_000;

let testDb: TestDb;
let admin: PgBoss;
let bindings: JobBindings;
let fx: CoreFixture;
let current = NOW;
const clock = () => current;
const running: QueueRuntime[] = [];

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  admin = new PgBoss({ connectionString: testDb.connectionString, schema: QUEUE_SCHEMA, migrate: false, supervise: false, schedule: false, registerInstance: false, max: 2 });
  admin.on('error', () => undefined);
  await admin.start();
  bindings = openJobBindings(testDb.connectionString, { now: clock });
});

afterAll(async () => {
  await bindings.close();
  await admin.stop({ graceful: false, close: true });
  await testDb.dispose();
});

beforeEach(async () => {
  current = NOW;
  fx = await createCoreFixture(testDb.db, 'Workspace of the worker');
});

afterEach(async () => {
  while (running.length > 0) await running.pop()?.stop({ timeoutMs: 5000 });
  await testDb.pool.query(`DELETE FROM ${QUEUE_SCHEMA}.job WHERE name LIKE 'reminders.%' OR name LIKE 'notifications.%'`);
});

function collectingLog(): JobLog & { readonly lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const write = (level: string) => (fields: Record<string, unknown>, message: string) => {
    lines.push({ level, message, ...fields });
  };
  return { lines, info: write('info'), warn: write('warn'), error: write('error') };
}

const ownQueue = (entry: { readonly queue: string }) => entry.queue.startsWith('reminders.') || entry.queue.startsWith('notifications.');

function start(options: { ticks?: readonly QueueTick[]; handlers?: JobBindings['handlers']; tickEverySeconds?: number; log?: JobLog } = {}): QueueRuntime {
  const runtime = openQueueRuntime(testDb.connectionString, {
    queues: QUEUES,
    handlers: options.handlers ?? bindings.handlers.filter(ownQueue),
    ticks: options.ticks ?? bindings.ticks.filter(ownQueue),
    tickEverySeconds: options.tickEverySeconds ?? 3600,
    now: clock,
    pollingIntervalSeconds: 0.5,
    log: options.log ?? collectingLog(),
  });
  running.push(runtime);
  return runtime;
}

async function task(title = 'Task for the worker') {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title });
}

async function scheduled(itemId: string, fireAt: Date) {
  return insertReminderRow(testDb.db, { workspaceId: fx.workspaceId, itemId, authorActorId: fx.actorId, triggerKind: 'at', daysBefore: null, timeOfDay: null, at: fireAt, fireAt });
}

async function stateOf(id: string) {
  const [row] = await testDb.db.select({ state: reminders.state, errorCode: reminders.errorCode, attempts: reminders.attempts, sentAt: reminders.sentAt }).from(reminders).where(eq(reminders.id, id));
  return row;
}

async function openJobs(workspaceId: string): Promise<number> {
  const { rows } = await testDb.pool.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM ${QUEUE_SCHEMA}.job WHERE name = 'reminders.dispatch' AND singleton_key = $1 AND state IN ('created', 'retry', 'active')`,
    [workspaceId],
  );
  return rows[0]?.total ?? 0;
}

describe('[worker:reminders-at-startup] the round at startup', () => {
  it('[worker:reminders-at-startup] with reminders already due before the runtime starts, the round at startup delivers all of them, as recovered, without waiting for the interval', async () => {
    const target = await task();
    const due = [await scheduled(target.id, new Date(NOW.getTime() - 60 * MINUTE)), await scheduled(target.id, new Date(NOW.getTime() - 30 * MINUTE))];
    const future = await scheduled(target.id, new Date(NOW.getTime() + 60 * MINUTE));

    await start({ tickEverySeconds: 3600 }).start();

    await waitFor(async () => (await Promise.all(due.map((item) => stateOf(item.id)))).every((row) => row?.state === 'recovered'), {
      timeoutMs: 20_000,
      description: 'the overdue reminders come out as recovered',
    });
    expect((await stateOf(future.id))?.state).toBe('scheduled');
  }, 40_000);
});

describe('[worker:reminders-tick] each interval\'s tick', () => {
  it('[worker:reminders-tick] with tickEverySeconds of 1 s, the reminder that comes due while the runtime is up goes out in the next round', async () => {
    const target = await task();
    const reminder = await scheduled(target.id, new Date(NOW.getTime() + MINUTE));
    await start({ tickEverySeconds: 1 }).start();
    expect((await stateOf(reminder.id))?.state).toBe('scheduled');

    current = new Date(NOW.getTime() + MINUTE + 5000);

    await waitFor(async () => (await stateOf(reminder.id))?.state === 'sent', { timeoutMs: 20_000, description: 'the reminder comes out in the next round' });
    expect((await stateOf(reminder.id))?.sentAt).toEqual(current);
  }, 40_000);

  it('[worker:reminders-tick] two ticks in a row do not leave two open jobs for the same workspace (exclusive queue by singletonKey)', async () => {
    const target = await task();
    await scheduled(target.id, new Date(NOW.getTime() - MINUTE));
    let rounds = 0;
    const counted = bindings.ticks.filter(ownQueue).map((tick) => ({
      ...tick,
      payloads: async (now: Date) => {
        if (tick.queue === 'reminders.dispatch') rounds += 1;
        return tick.payloads(now);
      },
    }));

    await start({ ticks: counted, handlers: [], tickEverySeconds: 1 }).start();
    await waitFor(() => rounds >= 3, { timeoutMs: 20_000, description: 'three rounds of the tick' });

    expect(await openJobs(fx.workspaceId)).toBe(1);
  }, 40_000);
});

function startTracing() {
  const exporter = new InMemorySpanExporter();
  const handle = startTelemetry({
    serviceName: 'test',
    environment: 'test',
    otlpEndpoint: 'http://127.0.0.1:4318',
    enabled: true,
    spanExporter: exporter,
    logExporter: {
      export: (_records, done) => {
        new InMemorySpanExporter().export([], done);
      },
      shutdown: () => Promise.resolve(), forceFlush: () => Promise.resolve() },
    scheduledDelayMillis: 100,
  });
  return { exporter, shutdown: () => handle.shutdown() };
}

function recordingLogger() {
  const lines: Record<string, unknown>[] = [];
  const log = createLogger({
    destination: {
      write: (line) => {
        lines.push(z.record(z.string(), z.unknown()).parse(JSON.parse(line)));
      },
    },
  });
  return { log, lines };
}

describe('[worker:reminder-failure-exhausted] attempts exhausted', () => {
  it('[worker:reminder-failure-exhausted] the trigger that refuses the notification makes the job retry; on the last attempt the reminder becomes failed and the job goes to the dead letter; with the trigger removed, retrying delivers it', async () => {
    const tracing = startTracing();
    const { log, lines } = recordingLogger();
    const title = `Confidential Zephyrus ${randomUUID().slice(0, 8)}`;
    const target = await task(title);
    const reminder = await scheduled(target.id, new Date(NOW.getTime() - MINUTE));
    await admin.updateQueue('reminders.dispatch', { retryLimit: 2, retryDelay: 1, retryBackoff: true });
    const name = `refusal_${randomUUID().replaceAll('-', '')}`;
    await testDb.pool.query(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.item_id = '${target.id}' THEN RAISE EXCEPTION 'Zephyrus refused %', NEW.item_id; END IF; RETURN NEW; END $$`);
    await testDb.pool.query(`CREATE TRIGGER ${name} BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION ${name}()`);
    try {
      await start({ tickEverySeconds: 1, log }).start();

      await waitFor(async () => (await stateOf(reminder.id))?.state === 'failed', { timeoutMs: 40_000, description: 'the reminder exhausts the attempts' });
      expect(await stateOf(reminder.id)).toMatchObject({ state: 'failed', errorCode: 'dispatch_failed', attempts: 3, sentAt: null });
      await waitFor(async () => (await testDb.pool.query(`SELECT 1 FROM ${QUEUE_SCHEMA}.job WHERE name = 'reminders.dispatch.dead'`)).rowCount === 1, {
        timeoutMs: 10_000,
        description: 'the job reaches the dead letter',
      });
      const deadLine = lines.find((line) => line['msg'] === 'job moved to the dead letter');
      expect(deadLine).toMatchObject({ level: 'error', job_queue: 'reminders.dispatch', job_attempt: 3, reason: 'handler_failed' });
      expect(deadLine?.['trace_id']).toMatch(/^[0-9a-f]{32}$/);
      expect(lines.filter((line) => line['msg'] === 'reminders did not go out').map((line) => line['job_attempt'])).toEqual([1, 2, 3]);
      for (const content of ['Zephyrus', 'confidential', title, target.ref]) expect(JSON.stringify(lines)).not.toContain(content);
    } finally {
      await testDb.pool.query(`DROP TRIGGER ${name} ON notifications`);
      await testDb.pool.query(`DROP FUNCTION ${name}()`);
      await tracing.shutdown();
    }

    current = new Date(NOW.getTime() + 10 * MINUTE);
    const retried = await createCore(testDb.db).retryReminder(fx.ctx, reminder.id, randomUUID(), current);
    expect(retried.response).toMatchObject({ state: 'scheduled', fireAt: current.toISOString(), errorCode: null });

    await waitFor(async () => (await stateOf(reminder.id))?.state === 'sent', { timeoutMs: 20_000, description: 'the try again delivers the reminder' });
    expect(await stateOf(reminder.id)).toMatchObject({ state: 'sent', errorCode: null, attempts: 0, sentAt: current });
  }, 90_000);
});

describe('[worker:runtime-ticks] the scheduling of the rounds', () => {
  const payloadOf = (workspaceId: string): JobPayloadBase => ({ version: JOB_PAYLOAD_VERSION, workspaceId: WorkspaceId.parse(workspaceId) });

  it('[worker:runtime-ticks] the round that fails becomes a warn with a fixed text, without the message, and does not bring down start; the next one runs', async () => {
    const log = collectingLog();
    let calls = 0;
    const failing: QueueTick = {
      queue: 'reminders.dispatch',
      everySeconds: 1,
      payloads: () => {
        calls += 1;
        return Promise.reject(new TypeError('postgres://user:secret@host/database'));
      },
    };

    await start({ ticks: [failing], handlers: [], tickEverySeconds: 1, log }).start();
    await waitFor(() => calls >= 2, { timeoutMs: 10_000, description: 'the second round' });

    expect(log.lines.filter((line) => line['message'] === 'tick round failed')[0]).toEqual({
      level: 'warn',
      message: 'tick round failed',
      job_queue: 'reminders.dispatch',
      error_type: 'TypeError',
    });
    expect(JSON.stringify(log.lines)).not.toContain('secret');
  }, 30_000);

  it('[worker:runtime-ticks] without tickEverySeconds the tick interval applies, and without a clock the payloads and handlers use the current time', async () => {
    const seen: Date[] = [];
    const tick: QueueTick = {
      queue: 'notifications.cleanup',
      everySeconds: 1,
      payloads: (now) => {
        seen.push(now);
        return Promise.resolve([]);
      },
    };
    const before = Date.now();
    const runtime = openQueueRuntime(testDb.connectionString, { queues: QUEUES, handlers: [], ticks: [tick], pollingIntervalSeconds: 0.5, log: collectingLog() });
    running.push(runtime);
    await runtime.start();
    await waitFor(() => seen.length >= 2, { timeoutMs: 10_000, description: 'the second round in the interval of the tick itself' });
    expect(seen.every((instant) => instant.getTime() >= before)).toBe(true);

    const own = openJobBindings(testDb.connectionString);
    try {
      const cleanup = own.handlers.find((handler) => handler.queue === 'notifications.cleanup');
      const ctx = { jobId: 'cleanup', queue: 'notifications.cleanup', attempt: 1, lastAttempt: false, signal: new AbortController().signal, log: collectingLog() };
      expect(await cleanup?.execute(payloadOf(fx.workspaceId), ctx)).toBe('done');
    } finally {
      await own.close();
    }
  }, 30_000);

  it('[worker:runtime-ticks] stop cancels the timer and waits for the round in progress; nothing runs after it', async () => {
    let release = () => {};
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    let inRound = false;
    const slow: QueueTick = {
      queue: 'notifications.cleanup',
      everySeconds: 1,
      payloads: async () => {
        calls += 1;
        if (calls === 2) {
          inRound = true;
          await blocked;
          inRound = false;
        }
        return [payloadOf(fx.workspaceId)];
      },
    };
    const runtime = start({ ticks: [slow], handlers: [], tickEverySeconds: 1 });
    await runtime.start();
    expect(calls).toBe(1);
    await waitFor(() => inRound, { timeoutMs: 10_000, description: 'the second round starts' });

    let stopped = false;
    const stopping = runtime.stop({ timeoutMs: 5000 }).then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);
    release();
    await stopping;

    expect(inRound).toBe(false);
    const callsAtStop = calls;
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    expect(calls).toBe(callsAtStop);
    expect(calls).toBe(2);
  }, 30_000);
});
