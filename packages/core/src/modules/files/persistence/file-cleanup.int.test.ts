import { JOB_PAYLOAD_VERSION, WorkspaceId, type JobPayloadBase } from '@physalis/contracts';
import { attachments, files, items } from '@physalis/db';
import {
  createAttachment,
  createCoreFixture,
  createTaskViaCore,
  holdLock,
  insertFileRow,
  openTestDb,
  startTestS3,
  waitFor,
  waitingSessions,
  type CoreFixture,
  type RunningTestS3,
  type TestDb,
} from '@physalis/testing';
import { AwsClient } from 'aws4fetch';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { Socket } from 'node:net';
import { PgBoss } from 'pg-boss';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { StorageConfig } from '../domain/storage-config.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { cleanupFiles, FILE_CLEANUP_BATCH_SIZE, FileCleanupError, workspacesWithCleanableFiles } from './files-cleanup.ts';
import { createObjectStorage } from './storage/object-storage.ts';
import { openJobBindings, type JobBindings } from '../../../composition/job-bindings.ts';
import { QUEUE_SCHEMA } from '../../../queue/index.ts';
import type { JobContext, JobLog } from '../../../queue/index.ts';
import { FILE_CLEANUP, QUEUES } from '../../../queue/index.ts';
import { openQueueRuntime, type QueueRuntime } from '../../../queue/index.ts';

const NOW = new Date('2026-11-18T12:00:00.000Z');
const HOUR = 3_600_000;
const TTL_MINUTES = 360;

let testDb: TestDb;
let s3: RunningTestS3;
let s3Client: AwsClient;
let storageConfig: StorageConfig;
let fx: CoreFixture;
let admin: PgBoss;
const stoppers: (() => Promise<void>)[] = [];
const running: QueueRuntime[] = [];

beforeAll(async () => {
  [testDb, s3] = await Promise.all([openTestDb({ max: 20 }), startTestS3()]);
  s3Client = new AwsClient({ ...s3.app, service: 's3', region: s3.region, retries: 0 });
  storageConfig = { endpoint: s3.endpoint, bucket: s3.bucket, accessKeyId: s3.app.accessKeyId, secretAccessKey: s3.app.secretAccessKey, region: s3.region, retryDelaysMs: [5, 5], requestTimeoutMs: 2000 };
  admin = new PgBoss({ connectionString: testDb.connectionString, schema: QUEUE_SCHEMA, migrate: false, supervise: false, schedule: false, registerInstance: false, max: 2 });
  admin.on('error', () => undefined);
  await admin.start();
}, 360_000);

afterAll(async () => {
  await admin.stop({ graceful: false, close: true });
  await testDb.dispose();
  await s3.stop();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of file cleanup');
});

afterEach(async () => {
  while (running.length > 0) await running.pop()?.stop({ timeoutMs: 5000 });
  while (stoppers.length > 0) await stoppers.pop()?.();
  await testDb.pool.query(`DELETE FROM ${QUEUE_SCHEMA}.job WHERE name LIKE 'file-cleanup%'`);
});

const storage = () => createObjectStorage(storageConfig);
const later = new Date(NOW.getTime() + 7 * HOUR);

async function putObject(storageKey: string, content = 'content'): Promise<void> {
  const response = await s3Client.fetch(`${s3.endpoint}/${s3.bucket}/${storageKey}`, { method: 'PUT', body: Buffer.from(content) });
  await response.arrayBuffer();
  expect(response.status).toBe(200);
}

async function objectExists(storageKey: string): Promise<boolean> {
  const response = await s3Client.fetch(`${s3.endpoint}/${s3.bucket}/${storageKey}`, { method: 'HEAD' });
  await response.arrayBuffer();
  return response.status === 200;
}

type Scenario = { readonly state: 'pending' | 'available' | 'deleted'; readonly age?: 'old' | 'recent'; readonly object?: boolean };

async function seedFile(fixture: CoreFixture, scenario: Scenario) {
  const at = scenario.age === 'recent' ? new Date(later.getTime() - HOUR) : new Date(NOW.getTime() - 2 * HOUR);
  const storageKey = `${fixture.workspaceId}/${randomUUID()}`;
  const ready =
    scenario.state === 'available' ? { sizeBytes: 8, sha256: 'a'.repeat(64), availableAt: at } : {};
  const ref = `FILE-${String(Math.floor(Math.random() * 1_000_000_000) + 1)}`;
  const { item } = await insertFileRow(testDb.db, { workspaceId: fixture.workspaceId, authorActorId: fixture.actorId, state: scenario.state, storageKey, createdAt: at, ref, ...ready });
  if (scenario.object !== false) await putObject(storageKey);
  return { id: item.id, storageKey };
}

const rowsLeft = async (ids: string[]) => (await testDb.db.select({ id: files.itemId }).from(files).where(inArray(files.itemId, ids))).map((row) => row.id);
const itemsLeft = async (ids: string[]) => (await testDb.db.select({ id: items.id }).from(items).where(inArray(items.id, ids))).map((row) => row.id);

describe('[worker:orphan-cleanup] the file cleanup', () => {
  it('[worker:orphan-cleanup] deletes the object and the rows of expired pending, of deleted and of ready-without-link expired; does not touch recent pending, recent ready nor ready attached', async () => {
    const oldPending = await seedFile(fx, { state: 'pending', age: 'old' });
    const recentPending = await seedFile(fx, { state: 'pending', age: 'recent' });
    const deleted = await seedFile(fx, { state: 'deleted', age: 'recent' });
    const oldReady = await seedFile(fx, { state: 'available', age: 'old' });
    const recentReady = await seedFile(fx, { state: 'available', age: 'recent' });
    const linked = await seedFile(fx, { state: 'available', age: 'old' });
    const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId });
    await createAttachment(testDb.db, { workspaceId: fx.workspaceId, ownerItemId: target.id, fileItemId: linked.id, authorActorId: fx.actorId });
    const unlinkedAfterRemoval = await seedFile(fx, { state: 'deleted', age: 'old' });
    const removedAttachment = await createAttachment(testDb.db, { workspaceId: fx.workspaceId, ownerItemId: target.id, fileItemId: unlinkedAfterRemoval.id, authorActorId: fx.actorId });
    await testDb.db.update(attachments).set({ deletedAt: sql`now()` }).where(eq(attachments.id, removedAttachment.id));

    const result = await cleanupFiles(testDb.db, storage(), fx.workspaceId, later, TTL_MINUTES);

    expect(result).toEqual({ removed: 4, failed: 0 });
    const gone = [oldPending, deleted, oldReady, unlinkedAfterRemoval];
    const kept = [recentPending, recentReady, linked];
    for (const file of gone) expect(await objectExists(file.storageKey), file.id).toBe(false);
    for (const file of kept) expect(await objectExists(file.storageKey), file.id).toBe(true);
    expect((await rowsLeft([...gone, ...kept].map((file) => file.id))).sort()).toEqual(kept.map((file) => file.id).sort());
    expect((await itemsLeft(gone.map((file) => file.id)))).toEqual([]);
    expect((await testDb.db.select().from(attachments).where(eq(attachments.fileItemId, unlinkedAfterRemoval.id)))).toHaveLength(0);
    expect((await testDb.db.select().from(attachments).where(eq(attachments.fileItemId, linked.id)))).toHaveLength(1);
  });

  it('[worker:orphan-cleanup] the tick enqueues only the workspaces with eligible files, and only one workspace per job', async () => {
    const other = await createCoreFixture(testDb.db, 'Workspace with nothing to clean');
    await seedFile(other, { state: 'pending', age: 'recent' });
    await seedFile(fx, { state: 'pending', age: 'old' });
    await seedFile(fx, { state: 'deleted', age: 'old' });

    const eligible = await workspacesWithCleanableFiles(testDb.db, later, TTL_MINUTES);

    expect(eligible).toContain(fx.workspaceId);
    expect(eligible).not.toContain(other.workspaceId);
    const bindings = openJobBindings(testDb.connectionString, { now: () => later, storage: storageConfig });
    stoppers.push(bindings.close);
    const tick = bindings.ticks.find((candidate) => candidate.queue === 'file-cleanup');
    expect(tick?.everySeconds).toBe(600);
    const payloads = await tick?.payloads(later);
    expect(payloads?.map((payload) => payload.workspaceId)).toContain(fx.workspaceId);
    expect(payloads?.map((payload) => payload.workspaceId)).not.toContain(other.workspaceId);
  });

  it('[worker:orphan-cleanup] with more than one batch, deletes them all', async () => {
    const many = await Promise.all(Array.from({ length: FILE_CLEANUP_BATCH_SIZE + 5 }, () => seedFile(fx, { state: 'deleted', age: 'old', object: false })));

    const result = await cleanupFiles(testDb.db, storage(), fx.workspaceId, later);

    expect(result).toEqual({ removed: FILE_CLEANUP_BATCH_SIZE + 5, failed: 0 });
    expect(await rowsLeft(many.map((file) => file.id))).toEqual([]);
  });

  it('[worker:orphan-cleanup] keeps agent-detached available files for 30 days and deletes them afterwards', async () => {
    const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId });
    const retained = await seedFile(fx, { state: 'available', age: 'old' });
    const attRetained = await createAttachment(testDb.db, { workspaceId: fx.workspaceId, ownerItemId: target.id, fileItemId: retained.id, authorActorId: fx.actorId });
    const detached29DaysAgo = new Date(NOW.getTime() - 29 * 24 * 60 * 60_000);
    await testDb.db.update(attachments).set({ deletedAt: detached29DaysAgo }).where(eq(attachments.id, attRetained.id));

    const expired = await seedFile(fx, { state: 'available', age: 'old' });
    const attExpired = await createAttachment(testDb.db, { workspaceId: fx.workspaceId, ownerItemId: target.id, fileItemId: expired.id, authorActorId: fx.actorId });
    const detached31DaysAgo = new Date(NOW.getTime() - 31 * 24 * 60 * 60_000);
    await testDb.db.update(attachments).set({ deletedAt: detached31DaysAgo }).where(eq(attachments.id, attExpired.id));

    const result = await cleanupFiles(testDb.db, storage(), fx.workspaceId, NOW, TTL_MINUTES);
    expect(result).toEqual({ removed: 1, failed: 0 });
    expect(await rowsLeft([retained.id, expired.id])).toEqual([retained.id]);
    expect(await objectExists(retained.storageKey)).toBe(true);
    expect(await objectExists(expired.storageKey)).toBe(false);
  });
});

describe('[worker:cleanup-race-with-link] the race between cleaning and attaching', () => {
  it('[worker:cleanup-race-with-link] with holdLock on the file row, the cleanup skips it without waiting and the file stays', async () => {
    const file = await seedFile(fx, { state: 'available', age: 'old' });
    const held = await holdLock(testDb.db, (tx) => tx.select({ id: files.itemId }).from(files).where(eq(files.itemId, file.id)).for('update'));

    const started = Date.now();
    const result = await cleanupFiles(testDb.db, storage(), fx.workspaceId, later, TTL_MINUTES);
    const elapsed = Date.now() - started;
    await held.release();

    expect(result).toEqual({ removed: 0, failed: 0 });
    expect(elapsed).toBeLessThan(5000);
    expect(await rowsLeft([file.id])).toEqual([file.id]);
    expect(await objectExists(file.storageKey)).toBe(true);
  });

  it('[worker:cleanup-race-with-link] an attach that waits on the lock of a deletion that commits ends in not_found file', async () => {
    const file = await seedFile(fx, { state: 'available', age: 'old' });
    const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId });
    const core = createCore(testDb.db);
    const held = await holdLock(testDb.db, async (tx) => {
      await tx.select({ id: files.itemId }).from(files).where(eq(files.itemId, file.id)).for('update');
      await tx.delete(files).where(eq(files.itemId, file.id));
      await tx.delete(items).where(eq(items.id, file.id));
    });

    const linking = core.addAttachment(fx.ctx, target.id, { fileId: file.id }, randomUUID()).then(
      () => null,
      (error: unknown) => (error instanceof DomainFailure ? error.error : error),
    );
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) >= 1, { timeoutMs: 20_000, description: 'the link to wait for the file lock' });
    await held.release();

    expect(await linking).toEqual({ kind: 'not_found', resource: 'file' });
    expect(await testDb.db.select().from(attachments).where(and(eq(attachments.workspaceId, fx.workspaceId), eq(attachments.fileItemId, file.id)))).toHaveLength(0);
  });

  it('[worker:cleanup-race-with-link] the file that has just been attached leaves the round, even if old', async () => {
    const file = await seedFile(fx, { state: 'available', age: 'old' });
    const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId });

    await createCore(testDb.db).addAttachment(fx.ctx, target.id, { fileId: file.id }, randomUUID());
    const result = await cleanupFiles(testDb.db, storage(), fx.workspaceId, later, TTL_MINUTES);

    expect(result).toEqual({ removed: 0, failed: 0 });
    expect(await objectExists(file.storageKey)).toBe(true);
  });
});

async function startPickyS3(marker: string): Promise<{ endpoint: string; deleted: string[] }> {
  const deleted: string[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      const path = request.url ?? '';
      if (path.includes(marker)) {
        response.writeHead(500).end();
        return;
      }
      deleted.push(path);
      response.writeHead(204).end();
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the server did not open a TCP port');
  stoppers.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  });
  return { endpoint: `http://127.0.0.1:${String(address.port)}`, deleted };
}

function context(overrides: Partial<JobContext> = {}): JobContext & { readonly lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const write = (level: string) => (fields: Record<string, unknown>, message: string) => {
    lines.push({ level, message, ...fields });
  };
  const log: JobLog = { info: write('info'), warn: write('warn'), error: write('error') };
  return { jobId: randomUUID(), queue: 'file-cleanup', attempt: 1, lastAttempt: false, signal: new AbortController().signal, log, lines, ...overrides };
}

describe('[worker:idempotent-cleanup] repeating the cleanup', () => {
  it('[worker:idempotent-cleanup] an object already gone from S3 is not an error, and repeating changes nothing', async () => {
    const file = await seedFile(fx, { state: 'deleted', age: 'old', object: false });

    const first = await cleanupFiles(testDb.db, storage(), fx.workspaceId, later, TTL_MINUTES);
    const second = await cleanupFiles(testDb.db, storage(), fx.workspaceId, later, TTL_MINUTES);

    expect(first).toEqual({ removed: 1, failed: 0 });
    expect(second).toEqual({ removed: 0, failed: 0 });
    expect(await rowsLeft([file.id])).toEqual([]);
  });

  it('[worker:idempotent-cleanup] an S3 failure on one file keeps its rows, the others in the batch go, and the handler throws so pg-boss retries, with only ids and counts in the log', async () => {
    const bad = `bad-${randomUUID()}`;
    const server = await startPickyS3(bad);
    const failingKey = `${fx.workspaceId}/${bad}`;
    const failing = await insertFileRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, state: 'deleted', storageKey: failingKey, title: 'sensitive-name.pdf' });
    const fine = await Promise.all([1, 2].map(() => seedFile(fx, { state: 'deleted', age: 'old', object: false })));
    const bindings = openJobBindings(testDb.connectionString, {
      now: () => later,
      storage: { ...storageConfig, endpoint: server.endpoint },
      pendingTtlMinutes: TTL_MINUTES,
    });
    stoppers.push(bindings.close);
    const handler = bindings.handlers.find((candidate) => candidate.queue === FILE_CLEANUP.name);
    const ctx = context({ attempt: 2 });
    const payload: JobPayloadBase = { version: JOB_PAYLOAD_VERSION, workspaceId: WorkspaceId.parse(fx.workspaceId) };

    await expect(handler?.execute(payload, ctx)).rejects.toBeInstanceOf(FileCleanupError);

    expect(await rowsLeft([failing.item.id, ...fine.map((file) => file.id)])).toEqual([failing.item.id]);
    expect(ctx.lines).toEqual([{ level: 'warn', message: 'files did not go out', job_queue: 'file-cleanup', job_id: ctx.jobId, job_attempt: 2, failed_count: 1 }]);
    expect(JSON.stringify(ctx.lines)).not.toContain('confidential');
    expect(JSON.stringify(ctx.lines)).not.toContain(bad);
    expect(server.deleted).toHaveLength(2);
    expect(new FileCleanupError().message).toBe('files did not go out in this attempt');
  });

  it('[worker:idempotent-cleanup] with more than one batch and one file that fails, the others in the following batches go, and the one that failed is not retried in the same job', async () => {
    const bad = `bad-${randomUUID()}`;
    const server = await startPickyS3(bad);
    const failing = await insertFileRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, state: 'deleted', storageKey: `${fx.workspaceId}/${bad}`, createdAt: new Date(NOW.getTime() - 5 * HOUR) });
    const fine = await Promise.all(Array.from({ length: FILE_CLEANUP_BATCH_SIZE + 3 }, () => seedFile(fx, { state: 'deleted', age: 'old', object: false })));

    const result = await cleanupFiles(testDb.db, createObjectStorage({ ...storageConfig, endpoint: server.endpoint }), fx.workspaceId, later);

    expect(result).toEqual({ removed: FILE_CLEANUP_BATCH_SIZE + 3, failed: 1 });
    expect(await rowsLeft([failing.item.id, ...fine.map((file) => file.id)])).toEqual([failing.item.id]);
    expect(server.deleted).toHaveLength(FILE_CLEANUP_BATCH_SIZE + 3);
  });

  it('[worker:idempotent-cleanup] the round that fails on one file does not retry that file in the same job and returns the count', async () => {
    const bad = `bad-${randomUUID()}`;
    const server = await startPickyS3(bad);
    await insertFileRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, state: 'deleted', storageKey: `${fx.workspaceId}/${bad}` });

    const result = await cleanupFiles(testDb.db, createObjectStorage({ ...storageConfig, endpoint: server.endpoint }), fx.workspaceId, later);

    expect(result).toEqual({ removed: 0, failed: 1 });
  });
});

describe('[worker:cleanup-no-storage] without S3 configuration', () => {
  it('[worker:cleanup-no-storage] the tick enqueues nothing and the handler does nothing', async () => {
    const file = await seedFile(fx, { state: 'deleted', age: 'old', object: false });
    const bindings = openJobBindings(testDb.connectionString, { now: () => later });
    stoppers.push(bindings.close);
    const tick = bindings.ticks.find((candidate) => candidate.queue === 'file-cleanup');
    const handler = bindings.handlers.find((candidate) => candidate.queue === 'file-cleanup');
    const payload: JobPayloadBase = { version: JOB_PAYLOAD_VERSION, workspaceId: WorkspaceId.parse(fx.workspaceId) };

    expect(await tick?.payloads(later)).toEqual([]);
    expect(await handler?.execute(payload, context())).toBe('done');

    expect(await rowsLeft([file.id])).toEqual([file.id]);
  });
});

describe('[worker:cleanup-by-runtime] the real runtime', () => {
  it('[worker:cleanup-by-runtime] the queue installed by the migration step, QUEUES and openJobBindings consume the job and clean the object and the rows', async () => {
    const orphan = await seedFile(fx, { state: 'pending', age: 'old' });
    const recent = await seedFile(fx, { state: 'pending', age: 'recent' });
    const bindings: JobBindings = openJobBindings(testDb.connectionString, { now: () => later, storage: storageConfig, pendingTtlMinutes: TTL_MINUTES });
    stoppers.push(bindings.close);
    const lines: Record<string, unknown>[] = [];
    const log: JobLog = {
      info: (fields, message) => void lines.push({ message, ...fields }),
      warn: (fields, message) => void lines.push({ message, ...fields }),
      error: (fields, message) => void lines.push({ message, ...fields }),
    };
    const runtime = openQueueRuntime(testDb.connectionString, {
      queues: QUEUES,
      handlers: bindings.handlers,
      ticks: bindings.ticks,
      tickEverySeconds: 1,
      now: () => later,
      pollingIntervalSeconds: 0.5,
      log,
    });
    running.push(runtime);

    await runtime.start();

    await waitFor(async () => (await rowsLeft([orphan.id])).length === 0, { timeoutMs: 30_000, description: 'the cleanup to delete the orphan file' });
    expect(await objectExists(orphan.storageKey)).toBe(false);
    expect(await itemsLeft([orphan.id])).toEqual([]);
    expect(await rowsLeft([recent.id])).toEqual([recent.id]);
    expect(await objectExists(recent.storageKey)).toBe(true);
    expect(JSON.stringify(lines)).not.toContain(orphan.storageKey);
  }, 60_000);
});
