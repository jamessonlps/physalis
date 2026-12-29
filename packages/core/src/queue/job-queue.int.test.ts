import { ItemJobPayload, JOB_PAYLOAD_VERSION, WorkspaceId } from '@physalis/contracts';
import { workspaces } from '@physalis/db';
import { openTestDb, waitFor, type TestDb } from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { PgBoss, type Job } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createJobQueue } from './job-queue.ts';
import { QUEUE_SCHEMA } from './definition.ts';
import type { QueueDefinition } from './definition.ts';
import { installQueueSchema } from './install.ts';

let testDb: TestDb;
let producer: PgBoss;
let worker: PgBoss;
const bossErrors: unknown[] = [];

function newBoss(connectionString: string): PgBoss {
  const boss = new PgBoss({
    connectionString,
    schema: QUEUE_SCHEMA,
    migrate: false,
    supervise: false,
    schedule: false,
    registerInstance: false,
    max: 2,
  });
  boss.on('error', (error) => bossErrors.push(error));
  return boss;
}

beforeAll(async () => {
  testDb = await openTestDb();
  producer = newBoss(testDb.connectionString);
  worker = newBoss(testDb.connectionString);
  await producer.start();
  await worker.start();
});

afterAll(async () => {
  await worker.stop({ graceful: false, close: true });
  await producer.stop({ graceful: false, close: true });
  await testDb.dispose();
});

async function jobsIn(queue: string): Promise<number> {
  const result = await testDb.pool.query<{ total: number }>(`SELECT count(*)::int AS total FROM ${QUEUE_SCHEMA}.job WHERE name = $1`, [queue]);
  return result.rows[0]?.total ?? 0;
}

function payloadFor(workspaceId: string): ItemJobPayload {
  return { version: JOB_PAYLOAD_VERSION, workspaceId: WorkspaceId.parse(workspaceId), itemId: randomUUID(), revision: 1, traceId: 'c'.repeat(32), spanId: 'd'.repeat(16) };
}

function definitionFor(name: string): QueueDefinition<ItemJobPayload> {
  return { name, payload: ItemJobPayload };
}

describe('[core:transactional-queue] enqueueing in the write transaction', () => {
  it('[core:transactional-queue] the template already brings the pg-boss schema, and installing it again changes nothing', async () => {
    const before = await testDb.pool.query<{ version: number }>(`SELECT version FROM ${QUEUE_SCHEMA}.version`);

    await installQueueSchema(testDb.connectionString);

    const after = await testDb.pool.query<{ version: number }>(`SELECT version FROM ${QUEUE_SCHEMA}.version`);
    expect(before.rows).toHaveLength(1);
    expect(before.rows[0]?.version).toBeGreaterThan(0);
    expect(after.rows).toEqual(before.rows);
  });

  it('[core:transactional-queue] with commit, the write and the job show up together, and a worker on another connection receives the job', async () => {
    const queue = `proof-commit-${randomUUID()}`;
    await producer.createQueue(queue);
    const jobs = createJobQueue(producer);
    const definition = definitionFor(queue);
    const workspaceId = randomUUID();
    const payload = payloadFor(workspaceId);

    const jobId = await testDb.db.transaction(async (tx) => {
      await tx.insert(workspaces).values({ id: workspaceId, name: 'Write with job' });
      const id = await jobs.enqueueInTransaction(tx, definition, payload);
      expect(await jobsIn(queue)).toBe(0);
      expect(await worker.fetch(queue)).toEqual([]);
      expect((await testDb.pool.query('SELECT 1 FROM workspaces WHERE id = $1', [workspaceId])).rowCount).toBe(0);
      return id;
    });

    expect(jobId).toEqual(expect.any(String));
    const received: Job<unknown>[] = [];
    await worker.work(queue, { pollingIntervalSeconds: 0.5 }, async (batch) => {
      received.push(...batch);
      await Promise.resolve();
    });
    await waitFor(() => received.length > 0, { timeoutMs: 10_000, description: 'the worker receives the confirmed job' });
    await worker.offWork(queue);

    expect(received.map((job) => [job.id, job.data])).toEqual([[jobId, payload]]);
    expect(await testDb.db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, workspaceId))).toEqual([
      { id: workspaceId },
    ]);
    expect(bossErrors).toEqual([]);
  });

  it('[core:transactional-queue] with rollback, neither the write nor the job exist', async () => {
    const queue = `proof-rollback-${randomUUID()}`;
    await producer.createQueue(queue);
    const jobs = createJobQueue(producer);
    const definition = definitionFor(queue);
    const workspaceId = randomUUID();
    let enqueued: string | null = null;

    const failure = testDb.db.transaction(async (tx) => {
      await tx.insert(workspaces).values({ id: workspaceId, name: 'Undone write' });
      enqueued = await jobs.enqueueInTransaction(tx, definition, payloadFor(workspaceId));
      throw new Error('failure after enqueueing');
    });

    await expect(failure).rejects.toThrow('failure after enqueueing');
    expect(enqueued).toEqual(expect.any(String));
    expect(await jobsIn(queue)).toBe(0);
    expect(await worker.fetch(queue)).toEqual([]);
    expect(await testDb.db.select().from(workspaces).where(eq(workspaces.id, workspaceId))).toEqual([]);
  });

  it('[core:transactional-queue] with no active span and no trace in the payload, the job stores the payload as it came', async () => {
    const queue = `proof-no-trace-${randomUUID()}`;
    await producer.createQueue(queue);
    const jobs = createJobQueue(producer);
    const workspaceId = randomUUID();
    const payload: ItemJobPayload = { version: JOB_PAYLOAD_VERSION, workspaceId: WorkspaceId.parse(workspaceId), itemId: randomUUID(), revision: 1 };

    const jobId = await testDb.db.transaction(async (tx) => jobs.enqueueInTransaction(tx, definitionFor(queue), payload));

    const [stored] = await producer.findJobs<unknown>(queue, { id: jobId ?? '' });
    expect(stored?.data).toEqual(payload);
  });

  it('[core:transactional-queue] a payload outside the contract (without the right version) is refused before writing', async () => {
    const queue = `proof-payload-${randomUUID()}`;
    await producer.createQueue(queue);
    const jobs = createJobQueue(producer);
    const definition = definitionFor(queue);
    const invalid = { ...payloadFor(randomUUID()), version: 2 };

    const failure = testDb.db.transaction(async (tx) =>
      Promise.resolve<unknown>(Reflect.apply(jobs.enqueueInTransaction, undefined, [tx, definition, invalid])),
    );

    await expect(failure).rejects.toThrow();
    expect(await jobsIn(queue)).toBe(0);
  });
});
