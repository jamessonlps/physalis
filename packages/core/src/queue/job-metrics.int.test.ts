import { ItemJobPayload, JOB_PAYLOAD_VERSION, WorkspaceId } from '@physalis/contracts';
import { METRIC_NAMES } from '@physalis/telemetry';
import { installMetrics } from '@physalis/telemetry/testing';
import { openTestDb, waitFor, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createJobQueue } from './job-queue.ts';
import { QUEUE_SCHEMA } from './definition.ts';
import type { QueueDefinition } from './definition.ts';
import { queueDepths } from './depth.ts';
import { createJobHandler } from './handler.ts';
import type { JobLog } from './handler.ts';
import { installQueueSchema } from './install.ts';
import { openQueueRuntime } from './runtime.ts';

let testDb: TestDb;
let producer: PgBoss;
const installed = installMetrics();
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
  await installed.dispose();
});

const silent: JobLog = { info: () => undefined, warn: () => undefined, error: () => undefined };
const FAST = { retryDelay: 1, retryBackoff: false } as const;

function definition(prefix: string, options: QueueDefinition['options'] = FAST): QueueDefinition<ItemJobPayload> {
  return { name: `${prefix}-${randomUUID().slice(0, 8)}`, payload: ItemJobPayload, options };
}

function payload(): ItemJobPayload {
  return { version: JOB_PAYLOAD_VERSION, workspaceId: WorkspaceId.parse(randomUUID()), itemId: randomUUID(), revision: 1 };
}

async function enqueue(queue: QueueDefinition<ItemJobPayload>): Promise<void> {
  const jobs = createJobQueue(producer);
  await testDb.db.transaction(async (tx) => jobs.enqueueInTransaction(tx, queue, payload()));
}

async function states(name: string): Promise<string[]> {
  const result = await testDb.pool.query<{ state: string }>(`SELECT state FROM ${QUEUE_SCHEMA}.job WHERE name = $1 ORDER BY created_on, id`, [name]);
  return result.rows.map((row) => row.state);
}

describe('[worker:metric-queues] jobs and duration per queue and outcome', () => {
  it('[worker:metric-queues] ok, discarded, retry, failure on the last attempt and dead letter of an invalid payload, each one with its own duration', async () => {
    installed.reset();
    const ok = definition('metric-ok');
    const stale = definition('metric-discarded');
    const failing = definition('metric-failure', { ...FAST, retryLimit: 1 });
    const invalid = definition('metric-invalid');
    const queues = [ok, stale, failing, invalid];
    await installQueueSchema(testDb.connectionString, queues);
    const runtime = openQueueRuntime(testDb.connectionString, {
      queues,
      handlers: [
        createJobHandler(ok, { handle: () => Promise.resolve() }),
        createJobHandler(stale, { handle: () => Promise.resolve(), isStale: () => Promise.resolve(true) }),
        createJobHandler(failing, { handle: () => Promise.reject(new Error('content-of-the-error-that-never-leaves')) }),
        createJobHandler(invalid, { handle: () => Promise.resolve() }),
      ],
      pollingIntervalSeconds: 0.5,
      log: silent,
    });
    toStop.push(runtime);
    await runtime.start();

    await enqueue(ok);
    await enqueue(stale);
    await enqueue(failing);
    await producer.send(invalid.name, { version: 99 });
    await waitFor(async () => (await states(`${failing.name}.dead`)).length === 1 && (await states(`${invalid.name}.dead`)).length === 1, { timeoutMs: 30_000, description: 'the dead jobs reach the dead letter' });
    await waitFor(async () => (await states(ok.name)).at(0) === 'completed' && (await states(stale.name)).at(0) === 'completed', { timeoutMs: 30_000, description: 'the good jobs to complete' });

    const snapshot = await installed.collect();
    const jobs = snapshot.points(METRIC_NAMES.queueJobs).map((point) => ({ ...point.attributes, value: point.value }));
    expect(jobs).toEqual(
      expect.arrayContaining([
        { 'physalis.queue': ok.name, 'physalis.outcome': 'ok', value: 1 },
        { 'physalis.queue': stale.name, 'physalis.outcome': 'discarded', value: 1 },
        { 'physalis.queue': failing.name, 'physalis.outcome': 'retry', value: 1 },
        { 'physalis.queue': failing.name, 'physalis.outcome': 'failed', value: 1 },
        { 'physalis.queue': invalid.name, 'physalis.outcome': 'dead', value: 1 },
      ]),
    );
    expect(jobs).toHaveLength(5);
    const durations = snapshot.points(METRIC_NAMES.queueJobDuration);
    expect(durations).toHaveLength(5);
    for (const point of durations) {
      expect(point.count).toBe(1);
      expect(point.sum).toBeGreaterThanOrEqual(0);
    }
    expect(JSON.stringify([jobs, durations])).not.toContain('content-of-the-error');
    await runtime.stop({ timeoutMs: 5000 });
  }, 60_000);
});

describe('[core:metric-queue-depth] the depth per queue and state', () => {
  it('[core:metric-queue-depth] counts created, retry, active and dead in a single query, with zero in the empty states, and completed does not count', async () => {
    const created = definition('prof-created');
    const retrying = definition('prof-retry', { retryDelay: 600, retryBackoff: false, retryLimit: 3 });
    const active = definition('prof-active');
    const dead = definition('prof-dead');
    const done = definition('prof-complete');
    const queues = [created, retrying, active, dead, done];
    await installQueueSchema(testDb.connectionString, queues);
    const runtime = openQueueRuntime(testDb.connectionString, {
      queues,
      handlers: [
        createJobHandler(retrying, { handle: () => Promise.reject(new Error('failure')) }),
        createJobHandler(active, { handle: () => new Promise<never>(() => undefined) }),
        createJobHandler(dead, { handle: () => Promise.resolve() }),
        createJobHandler(done, { handle: () => Promise.resolve() }),
      ],
      pollingIntervalSeconds: 0.5,
      log: silent,
    });
    toStop.push(runtime);
    await expect(runtime.depth()).rejects.toMatchObject({ code: 'not_started' });
    await runtime.start();

    await enqueue(created);
    await enqueue(created);
    await enqueue(retrying);
    await enqueue(active);
    await producer.send(dead.name, { version: 99 });
    await producer.send(dead.name, { version: 98 });
    await enqueue(done);
    await waitFor(
      async () =>
        (await states(retrying.name)).at(0) === 'retry' &&
        (await states(active.name)).at(0) === 'active' &&
        (await states(`${dead.name}.dead`)).length === 2 &&
        (await states(done.name)).at(0) === 'completed',
      { timeoutMs: 30_000, description: 'each queue reaches its state' },
    );

    const depths = await runtime.depth();
    expect(depths).toEqual(await queueDepths(producer.getDb(), queues.map((queue) => queue.name)));
    const of = (queue: QueueDefinition, state: string) => depths.find((depth) => depth.queue === queue.name && depth.state === state)?.count;
    expect(depths).toHaveLength(queues.length * 4);
    expect(of(created, 'created')).toBe(2);
    expect(of(retrying, 'retry')).toBe(1);
    expect(of(active, 'active')).toBe(1);
    expect(of(dead, 'dead')).toBe(2);
    expect(of(dead, 'created')).toBe(0);
    expect(of(done, 'created') === 0 && of(done, 'retry') === 0 && of(done, 'active') === 0 && of(done, 'dead') === 0).toBe(true);
    expect(depths.reduce((sum, depth) => sum + depth.count, 0)).toBe(6);
  }, 60_000);

  it('[core:metric-queue-depth] the query has a deadline: with the table locked it fails in seconds, undoes the transaction and does not leave the deadline on the pool connection', async () => {
    const queue = definition('prof-deadline');
    await installQueueSchema(testDb.connectionString, [queue]);
    const locker = await testDb.pool.connect();
    await locker.query('BEGIN');
    await locker.query(`LOCK TABLE ${QUEUE_SCHEMA}.job IN ACCESS EXCLUSIVE MODE`);
    let failure: unknown;
    try {
      failure = await queueDepths(producer.getDb(), [queue.name], { timeoutMs: 300 }).catch((error: unknown) => error);
    } finally {
      await locker.query('ROLLBACK');
      locker.release();
    }

    expect(failure).toMatchObject({ code: '57014' });
    const settings = await producer.getDb().executeSql('SHOW statement_timeout');
    expect(settings.rows).toEqual([{ statement_timeout: '0' }]);
    expect((await queueDepths(producer.getDb(), [queue.name])).map((depth) => depth.count)).toEqual([0, 0, 0, 0]);
  });

  it('[core:metric-queue-depth] an adapter without transactions runs the query directly, and a response outside the format is refused', async () => {
    const asked: string[] = [];
    const direct = { executeSql: (text: string) => Promise.resolve({ rows: asked.push(text) > 0 ? [{ name: 'queue', state: 'created', jobs: 4 }, { name: 'queue.dead', state: 'created', jobs: 1 }, { name: 'queue.dead', state: 'failed', jobs: 2 }] : [] }) };

    expect(await queueDepths(direct, ['queue'])).toEqual([
      { queue: 'queue', state: 'created', count: 4 },
      { queue: 'queue', state: 'retry', count: 0 },
      { queue: 'queue', state: 'active', count: 0 },
      { queue: 'queue', state: 'dead', count: 3 },
    ]);
    expect(asked).toHaveLength(1);
    await expect(queueDepths({ executeSql: () => Promise.resolve({ rows: [{ title: 'x' }] }) }, ['queue'])).rejects.toThrow();
  });
});
