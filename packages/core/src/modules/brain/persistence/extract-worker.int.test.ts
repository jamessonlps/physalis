import { JOB_PAYLOAD_VERSION, WorkspaceId, type JobPayloadBase } from '@physalis/contracts';
import { chunks, projectionState } from '@physalis/db';
import {
  createCoreFixture,
  createFakeEmbeddingPort,
  FAKE_CLOUD_SPACE,
  openTestDb,
  startTestS3,
  waitFor,
  type CoreFixture,
  type RunningTestS3,
  type TestDb,
} from '@physalis/testing';
import { eq, and, isNotNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import type { StorageConfig } from '../../files/index.ts';
import { createCore } from '../../../create-core.ts';
import { EXTRACT_BATCH_SIZE } from './extract.ts';
import { openJobBindings, EXTRACT_EVERY_SECONDS, type JobBindings } from '../../../composition/job-bindings.ts';
import type { JobContext, JobLog } from '../../../queue/index.ts';
import { EXTRACT, QUEUES } from '../../../queue/index.ts';
import { openQueueRuntime, type QueueRuntime } from '../../../queue/index.ts';

let testDb: TestDb;
let s3: RunningTestS3;
let core: ApiCore;
let config: StorageConfig;
let fx: CoreFixture;
const stoppers: (() => Promise<void>)[] = [];
const running: QueueRuntime[] = [];

beforeAll(async () => {
  [testDb, s3] = await Promise.all([openTestDb({ max: 20 }), startTestS3()]);
  config = { endpoint: s3.endpoint, bucket: s3.bucket, accessKeyId: s3.app.accessKeyId, secretAccessKey: s3.app.secretAccessKey, region: s3.region, retryDelaysMs: [5, 5], requestTimeoutMs: 5000 };
  core = createCore(testDb.db, { storage: config });
}, 360_000);

afterAll(async () => {
  await testDb.dispose();
  await s3.stop();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Extraction queue workspace');
});

afterEach(async () => {
  while (running.length > 0) await running.pop()?.stop({ timeoutMs: 5000 });
  while (stoppers.length > 0) await stoppers.pop()?.();
});

const utf8 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'utf8'));
const payload = (): JobPayloadBase => ({ version: JOB_PAYLOAD_VERSION, workspaceId: WorkspaceId.parse(fx.workspaceId) });

function context(): JobContext & { readonly lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const write = (level: string) => (fields: Record<string, unknown>, message: string) => {
    lines.push({ level, message, ...fields });
  };
  const log: JobLog = { info: write('info'), warn: write('warn'), error: write('error') };
  return { jobId: randomUUID(), queue: 'extract', attempt: 1, lastAttempt: false, signal: new AbortController().signal, log, lines };
}

async function sendAndLink(taskId: string, name: string, text: string): Promise<string> {
  const bytes = utf8(text);
  const file = await core.uploadFile(fx.ctx, {
    name,
    contentType: 'text/plain',
    contentLength: bytes.length,
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    }),
  });
  await core.addAttachment(fx.ctx, taskId, { fileId: file.id }, randomUUID());
  return file.id;
}

async function newTask(): Promise<string> {
  const { response } = await core.createTask(fx.ctx, { listId: fx.listId, title: 'Task for the attachments' }, randomUUID());
  return response.id;
}

const publishedIds = async (ids: string[]): Promise<string[]> =>
  (await testDb.db.select({ id: projectionState.itemId }).from(projectionState).where(and(eq(projectionState.workspaceId, fx.workspaceId), isNotNull(projectionState.publishedGeneration))))
    .map((row) => row.id)
    .filter((id) => ids.includes(id));

describe('[worker:extraction-by-runtime] the real runtime', () => {
  it('[worker:extraction-by-runtime] the tick of a workspace with a linked file leads to the extract job and to the chunks with a vector', async () => {
    const taskId = await newTask();
    const fileId = await sendAndLink(taskId, 'minutes.txt', 'Minutes of the meeting about the budget of works.');
    const port = createFakeEmbeddingPort();
    const bindings: JobBindings = openJobBindings(testDb.connectionString, { storage: config, embedding: () => port });
    stoppers.push(bindings.close);
    const tick = bindings.ticks.find((candidate) => candidate.queue === EXTRACT.name);
    expect(tick?.everySeconds).toBe(EXTRACT_EVERY_SECONDS);
    expect((await tick?.payloads(new Date()))?.map((item) => item.workspaceId)).toContain(fx.workspaceId);
    const lines: Record<string, unknown>[] = [];
    const log: JobLog = {
      info: (fields, message) => void lines.push({ message, ...fields }),
      warn: (fields, message) => void lines.push({ message, ...fields }),
      error: (fields, message) => void lines.push({ message, ...fields }),
    };
    const runtime = openQueueRuntime(testDb.connectionString, { queues: QUEUES, handlers: bindings.handlers, ticks: bindings.ticks, tickEverySeconds: 1, pollingIntervalSeconds: 0.5, log });
    running.push(runtime);

    await runtime.start();

    await waitFor(async () => (await testDb.db.select({ id: chunks.id }).from(chunks).where(and(eq(chunks.itemId, fileId), isNotNull(chunks.embedding)))).length > 0, {
      timeoutMs: 60_000,
      description: 'the extract job publishes the chunks of the file',
    });
    const rows = await testDb.db.select({ metadata: chunks.metadata, embedding: chunks.embedding, text: chunks.text }).from(chunks).where(eq(chunks.itemId, fileId));
    expect(rows[0]?.metadata).toMatchObject({ kind: 'file', extraction: 'text', mimeType: 'text/plain' });
    expect(rows[0]?.embedding).toHaveLength(64);
    expect(rows[0]?.text).toContain('Minutes of the meeting');
    expect(port.calls.every((call) => call.space.model === FAKE_CLOUD_SPACE.model)).toBe(true);
    expect(JSON.stringify(lines)).not.toContain('minutes.txt');
    expect(JSON.stringify(lines)).not.toContain('budget');
  }, 120_000);
});

describe('[worker:extraction-limited-round] five files per round', () => {
  it('[worker:extraction-limited-round] with 7 eligible files, one round processes 5 in creation order and the next one the remaining 2', async () => {
    const taskId = await newTask();
    const ids: string[] = [];
    for (let index = 1; index <= 7; index += 1) ids.push(await sendAndLink(taskId, `file-${String(index)}.txt`, `Text of the file number ${String(index)} of the queue.`));
    const bindings = openJobBindings(testDb.connectionString, { storage: config, embedding: () => createFakeEmbeddingPort() });
    stoppers.push(bindings.close);
    const handler = bindings.handlers.find((candidate) => candidate.queue === EXTRACT.name);

    expect(await handler?.execute(payload(), context())).toBe('done');

    expect(EXTRACT_BATCH_SIZE).toBe(5);
    expect((await publishedIds(ids)).sort()).toEqual(ids.slice(0, 5).sort());

    expect(await handler?.execute(payload(), context())).toBe('done');

    expect((await publishedIds(ids)).sort()).toEqual([...ids].sort());
    expect(await handler?.execute(payload(), context())).toBe('done');
    expect(await handler?.execute({ ...payload(), extra: true }, context())).toBe('invalid');
  }, 180_000);
});

describe('[worker:extraction-no-storage] without S3 configuration', () => {
  it('[worker:extraction-no-storage] the tick enqueues nothing and the handler writes nothing', async () => {
    const taskId = await newTask();
    const fileId = await sendAndLink(taskId, 'no-s3.txt', 'Text nobody will read now.');
    const bindings = openJobBindings(testDb.connectionString, { embedding: () => createFakeEmbeddingPort() });
    stoppers.push(bindings.close);
    const tick = bindings.ticks.find((candidate) => candidate.queue === EXTRACT.name);
    const handler = bindings.handlers.find((candidate) => candidate.queue === EXTRACT.name);

    expect(await tick?.payloads(new Date())).toEqual([]);
    expect(await handler?.execute(payload(), context())).toBe('done');

    expect(await testDb.db.select({ id: chunks.id }).from(chunks).where(eq(chunks.itemId, fileId))).toEqual([]);
    expect(await publishedIds([fileId])).toEqual([]);
  }, 120_000);
});
