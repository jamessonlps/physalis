import { ItemJobPayload, JOB_PAYLOAD_VERSION, WorkspaceId } from '@physalis/contracts';
import { createTestDatabase, openTestDb, waitFor, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createJobQueue } from './job-queue.ts';
import { bossErrorListener } from './boss-errors.ts';
import { QUEUE_SCHEMA } from './definition.ts';
import type { QueueDefinition } from './definition.ts';
import { createJobHandler } from './handler.ts';
import type { JobLog } from './handler.ts';
import { installQueueSchema } from './install.ts';
import { QUEUES } from './registry.ts';
import { openQueueRuntime, QueueRuntimeError } from './runtime.ts';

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

const FAST = { retryDelay: 1, retryBackoff: false } as const;

function definition(prefix: string, options: QueueDefinition['options'] = FAST): QueueDefinition<ItemJobPayload> {
  return { name: `${prefix}-${randomUUID()}`, payload: ItemJobPayload, options };
}

function payload(): ItemJobPayload {
  return { version: JOB_PAYLOAD_VERSION, workspaceId: WorkspaceId.parse(randomUUID()), itemId: randomUUID(), revision: 1 };
}

function collectingLog(): JobLog & { readonly lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const write = (level: string) => (fields: Record<string, unknown>, message: string) => {
    lines.push({ level, message, ...fields });
  };
  return { lines, info: write('info'), warn: write('warn'), error: write('error') };
}

async function enqueue(queue: QueueDefinition<ItemJobPayload>, item: ItemJobPayload = payload()): Promise<string> {
  const jobs = createJobQueue(producer);
  const id = await testDb.db.transaction(async (tx) => jobs.enqueueInTransaction(tx, queue, item));
  if (id === null) throw new Error('the job was not stored');
  return id;
}

interface JobRow {
  readonly id: string;
  readonly state: string;
  readonly retry_count: number;
  readonly data: unknown;
  readonly output: unknown;
}

async function jobRows(db: TestDb, name: string): Promise<JobRow[]> {
  const result = await db.pool.query<JobRow>(`SELECT id, state, retry_count, data, output FROM ${QUEUE_SCHEMA}.job WHERE name = $1 ORDER BY created_on, id`, [name]);
  return result.rows;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

describe('[core:queue-no-schema-no-create] start never creates the schema or the queue', () => {
  it('[core:queue-no-schema-no-create] on an empty database, start fails and the pgboss schema still does not exist', async () => {
    const empty = await openTestDb({ template: 'template0' });
    try {
      const runtime = openQueueRuntime(empty.connectionString, { queues: [definition('proof-no-schema')], log: collectingLog() });

      const failure = runtime.start();

      await expect(failure).rejects.toBeInstanceOf(QueueRuntimeError);
      await expect(failure).rejects.toMatchObject({ code: 'not_ready' });
      await expect(failure).rejects.toThrow(/db:migrate/);
      const schema = await empty.pool.query<{ found: string | null }>(`SELECT to_regnamespace('${QUEUE_SCHEMA}')::text AS found`);
      expect(schema.rows[0]?.found).toBeNull();
      expect(await runtime.health()).toBe(false);
    } finally {
      await empty.dispose();
    }
  });

  it('[core:queue-no-schema-no-create] with the schema but without the queue registered, start fails saying which one and does not create the queue', async () => {
    const missing = definition('proof-no-queue');
    const runtime = openQueueRuntime(testDb.connectionString, { queues: [missing], log: collectingLog() });

    const failure = runtime.start();

    await expect(failure).rejects.toMatchObject({ code: 'missing_queue' });
    await expect(failure).rejects.toThrow(missing.name);
    const rows = await testDb.pool.query(`SELECT name FROM ${QUEUE_SCHEMA}.queue WHERE name LIKE $1`, [`${missing.name}%`]);
    expect(rows.rows).toEqual([]);
  });

  it('[core:queue-no-schema-no-create] a handler for a queue that does not exist also fails and does not create it', async () => {
    const orphan = definition('proof-orphan');
    const runtime = openQueueRuntime(testDb.connectionString, {
      queues: [],
      handlers: [createJobHandler(orphan, { handle: () => Promise.resolve() })],
      log: collectingLog(),
    });

    await expect(runtime.start()).rejects.toMatchObject({ code: 'missing_queue' });
    expect((await testDb.pool.query(`SELECT 1 FROM ${QUEUE_SCHEMA}.queue WHERE name = $1`, [orphan.name])).rowCount).toBe(0);
  });
});

describe('[core:queue-health] health', () => {
  it('[core:queue-health] gives false before start, true with the runtime started and false after stop', async () => {
    const runtime = openQueueRuntime(testDb.connectionString, { queues: [], handlers: [], log: collectingLog() });

    expect(await runtime.health()).toBe(false);
    await runtime.start();
    expect(await runtime.health()).toBe(true);
    await runtime.stop({ timeoutMs: 1000 });
    expect(await runtime.health()).toBe(false);
  });

  it('[core:queue-health] with the runtime started and the database down, gives false', async () => {
    const database = await createTestDatabase();
    const log = collectingLog();
    const runtime = openQueueRuntime(database.connectionString, { queues: [], handlers: [], log, superviseIntervalSeconds: 60 });
    await runtime.start();
    expect(await runtime.health()).toBe(true);

    await database.drop();

    expect(await runtime.health()).toBe(false);
    await runtime.stop({ timeoutMs: 1000 });
  });
});

describe('[core:queue-graceful-stop] stop waits for the active job', () => {
  it('[core:queue-graceful-stop] the active job ends completed, does not go back to the queue and no new job is picked up after stop', async () => {
    const queue = definition('proof-stop');
    await installQueueSchema(testDb.connectionString, [queue]);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    let handlerFinishedAt = 0;
    const runtime = openQueueRuntime(testDb.connectionString, {
      queues: [queue],
      handlers: [
        createJobHandler(queue, {
          handle: async () => {
            calls += 1;
            await gate;
            handlerFinishedAt = Date.now();
          },
        }),
      ],
      pollingIntervalSeconds: 0.5,
      log: collectingLog(),
    });
    await runtime.start();
    const first = await enqueue(queue);
    await waitFor(() => calls === 1, { timeoutMs: 20_000, description: 'the handler takes the first job' });
    const second = await enqueue(queue);

    setTimeout(release, 600);
    await runtime.stop({ timeoutMs: 20_000 });
    const stoppedAt = Date.now();
    const third = await enqueue(queue);
    await sleep(1500);

    expect(stoppedAt).toBeGreaterThanOrEqual(handlerFinishedAt);
    const rows = new Map((await jobRows(testDb, queue.name)).map((row) => [row.id, row]));
    expect(rows.get(first)).toMatchObject({ state: 'completed', retry_count: 0 });
    expect(rows.get(second)?.state).toBe('created');
    expect(rows.get(third)?.state).toBe('created');
    expect(calls).toBe(1);
    expect(await runtime.health()).toBe(false);
  });
});

describe('[core:job-payload-invalid] payload outside the schema', () => {
  it('[core:job-payload-invalid] goes to the dead letter on the first attempt, with no retry and without calling the handler', async () => {
    const queue = definition('proof-invalid', { retryLimit: 3, retryDelay: 1 });
    await installQueueSchema(testDb.connectionString, [queue]);
    let calls = 0;
    const log = collectingLog();
    const options = {
      queues: [queue],
      handlers: [createJobHandler(queue, { handle: () => { calls += 1; return Promise.resolve(); } })],
      pollingIntervalSeconds: 0.5,
      log,
    };
    const runtime = openQueueRuntime(testDb.connectionString, options);
    toStop.push(runtime);
    await runtime.start();
    const invalid = { version: 99, secretValue: 'content-of-the-invalid-payload' };

    await producer.send(queue.name, invalid);

    const dead = `${queue.name}.dead`;
    await waitFor(async () => (await jobRows(testDb, dead)).length === 1, { timeoutMs: 20_000, description: 'the invalid job reaches the dead letter' });
    expect(calls).toBe(0);
    expect(await jobRows(testDb, queue.name)).toMatchObject([{ state: 'failed', retry_count: 0, data: invalid }]);
    expect(await jobRows(testDb, dead)).toMatchObject([{ data: invalid }]);
    const deadLines = log.lines.filter((line) => line['message'] === 'job moved to the dead letter');
    expect(deadLines).toEqual([{ level: 'error', message: 'job moved to the dead letter', job_queue: queue.name, job_attempt: 1, reason: 'invalid_payload' }]);
    expect(JSON.stringify(log.lines)).not.toContain('content-of-the-invalid-payload');
    const [summary, ...others] = await runtime.deadLetterSummary();
    expect(others).toEqual([]);
    expect(summary).toMatchObject({ queue: queue.name, count: 1 });
    expect(summary?.oldestAgeSeconds).toBeGreaterThanOrEqual(0);

    const restarted = openQueueRuntime(testDb.connectionString, { ...options, log });
    toStop.push(restarted);
    await restarted.start();

    const warnings = log.lines.filter((line) => line['message'] === 'jobs in the dead letter');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ level: 'warn', job_queue: queue.name, dead_count: 1 });
    expect(typeof warnings[0]?.['oldest_age_seconds']).toBe('number');
  });
});

describe('[worker:crash-after-effect] delivers at least once', () => {
  it('[worker:crash-after-effect] the runtime crashes after the effect and without completing; the job beats the expiry, another runtime redoes it and the effect exists only once', async () => {
    const queue = definition('proof-crash', { retryLimit: 2, retryDelay: 1, retryBackoff: false, expireInSeconds: 1 });
    await installQueueSchema(testDb.connectionString, [queue]);
    await testDb.pool.query('CREATE TABLE IF NOT EXISTS proof_effects (effect_key text PRIMARY KEY)');
    const applied = { first: 0, second: 0 };
    const log = collectingLog();

    const effectHandler = (counter: 'first' | 'second', hang: boolean) =>
      createJobHandler(queue, {
        handle: async (_item, ctx) => {
          applied[counter] += 1;
          await testDb.pool.query('INSERT INTO proof_effects (effect_key) VALUES ($1) ON CONFLICT (effect_key) DO NOTHING', [ctx.jobId]);
          if (hang) await new Promise<never>(() => undefined);
        },
      });
    const base = { queues: [queue], pollingIntervalSeconds: 0.5, superviseIntervalSeconds: 1, log } as const;
    const crashing = openQueueRuntime(`${testDb.connectionString}?application_name=proof-crash`, { ...base, handlers: [effectHandler('first', true)] });
    toStop.push(crashing);
    await crashing.start();
    const jobId = await enqueue(queue);
    await waitFor(() => applied.first === 1, { timeoutMs: 20_000, description: 'the first runtime writes the effect' });
    await waitFor(async () => (await jobRows(testDb, queue.name))[0]?.state === 'active', { timeoutMs: 20_000, description: 'the job stays active' });

    await testDb.pool.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'proof-crash'`);
    const recovering = openQueueRuntime(testDb.connectionString, { ...base, handlers: [effectHandler('second', false)] });
    toStop.push(recovering);
    await recovering.start();

    await waitFor(async () => (await jobRows(testDb, queue.name))[0]?.state === 'completed', { timeoutMs: 60_000, description: 'the other runtime redoes the expired job' });
    const effects = await testDb.pool.query('SELECT effect_key FROM proof_effects WHERE effect_key = $1', [jobId]);
    expect(effects.rows).toEqual([{ effect_key: jobId }]);
    expect(applied).toEqual({ first: 1, second: 1 });
    expect(await jobRows(testDb, queue.name)).toMatchObject([{ id: jobId, state: 'completed', retry_count: 1 }]);
  }, 90_000);
});

describe('runtime: states and errors', () => {
  it('starts only once, stop without start does nothing and the dead letter summary requires the started runtime', async () => {
    const runtime = openQueueRuntime(testDb.connectionString);

    await runtime.stop();
    await expect(runtime.deadLetterSummary()).rejects.toMatchObject({ code: 'not_started' });
    await runtime.start();
    await expect(runtime.start()).rejects.toMatchObject({ code: 'already_started' });
    expect(await runtime.deadLetterSummary()).toEqual([
      { queue: 'reminders.dispatch', count: 0, oldestAgeSeconds: null },
      { queue: 'notifications.cleanup', count: 0, oldestAgeSeconds: null },
      { queue: 'doc-ops', count: 0, oldestAgeSeconds: null },
      { queue: 'file-cleanup', count: 0, oldestAgeSeconds: null },
      { queue: 'chunk-embed', count: 0, oldestAgeSeconds: null },
      { queue: 'reindex', count: 0, oldestAgeSeconds: null },
      { queue: 'link', count: 0, oldestAgeSeconds: null },
      { queue: 'extract', count: 0, oldestAgeSeconds: null },
      { queue: 'import-retry', count: 0, oldestAgeSeconds: null },
      { queue: 'trash-purge', count: 0, oldestAgeSeconds: null },
      { queue: 'link-item', count: 0, oldestAgeSeconds: null },
      { queue: 'github-sync', count: 0, oldestAgeSeconds: null },
    ]);
    await runtime.stop();
    await runtime.stop();
    expect(await runtime.health()).toBe(false);
  });

  it('the registry brings the reminder firing, the notification and file cleanups (the three exclusive), the collab doc-ops with the default policy, chunk-embed short, reindex exclusive, link exclusive, extract exclusive, import-retry with the default policy, trash-purge exclusive, link-item short and github-sync short', () => {
    expect(QUEUES.map((queue) => [queue.name, queue.options?.policy])).toEqual([
      ['reminders.dispatch', 'exclusive'],
      ['notifications.cleanup', 'exclusive'],
      ['doc-ops', undefined],
      ['file-cleanup', 'exclusive'],
      ['chunk-embed', 'short'],
      ['reindex', 'exclusive'],
      ['link', 'exclusive'],
      ['extract', 'exclusive'],
      ['import-retry', undefined],
      ['trash-purge', 'exclusive'],
      ['link-item', 'short'],
      ['github-sync', 'short'],
    ]);
  });

  it('the pg-boss error listener writes only the error type, never the message', () => {
    const log = collectingLog();
    const listen = bossErrorListener(log);

    listen(new TypeError('postgres://user:secret@host/database'));
    listen('loose text');

    expect(log.lines).toEqual([
      { level: 'error', message: 'pg-boss error', error_type: 'TypeError' },
      { level: 'error', message: 'pg-boss error', error_type: 'string' },
    ]);
  });
});
