import { createAiRuntime, readAiEnv, type AiEnv } from '@physalis/ai';
import { DocId, WorkspaceId } from '@physalis/contracts';
import {
  createCollabStore,
  createCore,
  DomainFailure,
  indexItem,
  lazyJobQueue,
  openJobBindings,
  openQueueRuntime,
  QUEUES,
  reindexWorkspace,
  type ApiCore,
  type EmbeddingPortFactory,
  type JobBindings,
  type JobLog,
  type JobQueue,
  type QueueRuntime,
} from '@physalis/core';
import { createCoreFixture, openTestDb, waitFor, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createEmbeddingPort } from './embedding.ts';

let testDb: TestDb;
let fx: CoreFixture;
let plain: ApiCore;
const runtimes: QueueRuntime[] = [];
const bindingsOpened: JobBindings[] = [];
const queues: { close: () => Promise<void> }[] = [];

beforeAll(async () => {
  testDb = await openTestDb({ max: 30 });
  plain = createCore(testDb.db);
});

afterAll(async () => {
  for (const bindings of bindingsOpened) await bindings.close();
  for (const queue of queues) await queue.close();
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for the indexing worker');
});

afterEach(async () => {
  while (runtimes.length > 0) await runtimes.pop()?.stop({ timeoutMs: 5000 });
  await testDb.pool.query("DELETE FROM pgboss.job WHERE name IN ('chunk-embed', 'reindex', 'chunk-embed.dead', 'reindex.dead')");
});

const key = () => `k-${randomUUID()}`;
const silentLog: JobLog = { info: () => undefined, warn: () => undefined, error: () => undefined };

function portFactory(env: AiEnv, fetchFn?: typeof fetch): EmbeddingPortFactory {
  const runtime = createAiRuntime(fetchFn === undefined ? { env } : { env, fetch: fetchFn });
  return (budget) => createEmbeddingPort({ runtime, env: env.embedding, budget, log: silentLog });
}

function bindingsWith(factory: EmbeddingPortFactory): JobBindings {
  const bindings = openJobBindings(testDb.connectionString, { embedding: factory });
  bindingsOpened.push(bindings);
  return bindings;
}

function startRuntime(bindings: JobBindings, queuesHandled: readonly string[], withTicks = false): QueueRuntime {
  const runtime = openQueueRuntime(testDb.connectionString, {
    queues: QUEUES,
    handlers: bindings.handlers.filter((handler) => queuesHandled.includes(handler.queue)),
    ticks: withTicks ? bindings.ticks.filter((tick) => queuesHandled.includes(tick.queue)) : [],
    tickEverySeconds: 3600,
    pollingIntervalSeconds: 0.5,
    log: silentLog,
  });
  runtimes.push(runtime);
  return runtime;
}

function queuedCore(): { core: ApiCore; source: () => Promise<JobQueue> } {
  const queue = lazyJobQueue(testDb.connectionString);
  queues.push(queue);
  return { core: createCore(testDb.db, { jobQueue: queue.source, indexDebounceSeconds: 0 }), source: queue.source };
}

interface ChunkRow {
  readonly ordinal: number;
  readonly dims: number | null;
  readonly trace_id: string | null;
  readonly text: string;
}

async function chunksOf(itemId: string): Promise<ChunkRow[]> {
  const result = await testDb.pool.query<ChunkRow>(
    'SELECT ordinal, vector_dims(embedding) AS dims, trace_id, text FROM chunks WHERE item_id = $1 ORDER BY generation, ordinal',
    [itemId],
  );
  return result.rows;
}

async function usageOf(workspaceId: string) {
  const result = await testDb.pool.query<{ state: string; feature: string; provider: string }>(
    'SELECT state, feature, provider FROM ai_usage WHERE workspace_id = $1 ORDER BY created_at',
    [workspaceId],
  );
  return result.rows;
}

async function newTask(core: ApiCore, title = 'Task for the worker') {
  return (await core.createTask(fx.ctx, { listId: fx.listId, title, descriptionMd: 'Description of the task.' }, key())).response;
}

async function newDoc(core: ApiCore, contentMd: string) {
  return (await core.createDoc(fx.ctx, { title: 'Doc do worker', location: { kind: 'space', id: fx.spaceId }, contentMd }, key())).response;
}

const FAKE_ENV = readAiEnv({ AI_PROVIDER: 'fake' });

describe('[worker:batch-embedding] batched embeddings', () => {
  it('[worker:batch-embedding] a doc with N chunks takes ceil(N / 64) calls, with one ai_usage row settled per batch', async () => {
    const sections = Array.from({ length: 130 }, (_, i) => `# Section ${String(i)}\n\n${'p'.repeat(240)} ${String(i)}`).join('\n\n');
    const doc = await newDoc(plain, sections);
    const port = portFactory(FAKE_ENV)(plain);

    expect(await indexItem(testDb.db, fx.workspaceId, doc.id, { embedding: port })).toBe('published');

    const rows = await chunksOf(doc.id);
    expect(rows).toHaveLength(130);
    expect(rows.every((row) => row.dims === 64)).toBe(true);
    expect(await usageOf(fx.workspaceId)).toEqual(Array.from({ length: Math.ceil(130 / 64) }, () => ({ state: 'settled', feature: 'embedding', provider: 'fake' })));
  });
});

describe('[worker:local-only-cloud-refusal] local-only through the real adapter', () => {
  it('[worker:local-only-cloud-refusal] forced to ask the cloud for a local_only scope, receives ai_policy_local_only and nothing is written', async () => {
    await plain.setSpaceAiPolicy(fx.ctx, fx.spaceId, { aiPolicy: 'local_only' }, key());
    const task = await newTask(plain);
    const port = portFactory(FAKE_ENV)(plain);
    const cloud = port.spaces.cloud;
    if (cloud === null) throw new Error('no cloud space');

    const failure = port.embed(['text of the item'], cloud, { context: fx.ctx, spaceIds: [fx.spaceId] });
    await expect(failure).rejects.toBeInstanceOf(DomainFailure);
    await expect(failure).rejects.toMatchObject({ error: { kind: 'conflict', reason: 'ai_policy_local_only' } });
    expect(await usageOf(fx.workspaceId)).toEqual([]);
    expect(await chunksOf(task.id)).toEqual([]);

    expect(await indexItem(testDb.db, fx.workspaceId, task.id, { embedding: port })).toBe('published');
    expect(await usageOf(fx.workspaceId)).toEqual([{ state: 'settled', feature: 'embedding', provider: 'fake_local' }]);
  });
});

describe('[worker:embedding-failure-and-budget] provider failure and the daily cap', () => {
  it('[worker:embedding-failure-and-budget] a failing provider is retried and goes to the dead letter', async () => {
    const env = readAiEnv({ OPENAI_API_KEY: `key-${randomUUID()}`, AI_EMBEDDING_MODEL: 'openai/text-embedding-3-small' });
    const down: typeof fetch = () => Promise.resolve(new Response(JSON.stringify({ error: { message: 'out of service' } }), { status: 500, headers: { 'content-type': 'application/json' } }));
    const bindings = bindingsWith(portFactory(env, down));
    await testDb.pool.query("UPDATE pgboss.queue SET retry_limit = 1, retry_delay = 1, retry_backoff = false, retry_delay_max = NULL WHERE name = 'chunk-embed'");
    try {
      const { core } = queuedCore();
      await newTask(core);
      await testDb.pool.query("UPDATE pgboss.job SET retry_limit = 1, retry_delay = 1, retry_backoff = false, retry_delay_max = NULL WHERE name = 'chunk-embed'");
      const runtime = startRuntime(bindings, ['chunk-embed']);
      await runtime.start();
      await waitFor(async () => (await runtime.deadLetterSummary()).some((summary) => summary.queue === 'chunk-embed' && summary.count === 1), {
        timeoutMs: 30_000,
        description: 'the job goes to the dead letter',
      });
      expect(await usageOf(fx.workspaceId)).toEqual([
        { state: 'released', feature: 'embedding', provider: 'openai' },
        { state: 'released', feature: 'embedding', provider: 'openai' },
      ]);
    } finally {
      await testDb.pool.query("UPDATE pgboss.queue SET retry_limit = 5, retry_delay = 30, retry_backoff = true, retry_delay_max = 900 WHERE name = 'chunk-embed'");
    }
  }, 60_000);

  it('[worker:embedding-failure-and-budget] a daily cap exceeded ends without error and leaves the item deferred; the sweep publishes it when the budget returns', async () => {
    const task = await newTask(plain);
    const tight = portFactory(readAiEnv({ AI_PROVIDER: 'fake', AI_DAILY_LIMIT_USD: '0.000001' }))(plain);
    expect(await indexItem(testDb.db, fx.workspaceId, task.id, { embedding: tight })).toBe('deferred');
    expect(await chunksOf(task.id)).toEqual([]);
    expect((await reindexWorkspace(testDb.db, fx.workspaceId, { embedding: tight, log: silentLog })).outcomes).toEqual(['deferred']);

    const result = await reindexWorkspace(testDb.db, fx.workspaceId, { embedding: portFactory(FAKE_ENV)(plain), log: silentLog });
    expect(result.outcomes).toEqual(['published']);
    expect((await chunksOf(task.id))[0]?.dims).toBe(64);
  });
});

describe('[worker:indexing-by-runtime] indexing through the runtime', () => {
  it('[worker:indexing-by-runtime] creating a task, commenting without changing the revision and publishing the doc projection lead to the new chunks', async () => {
    const runtime = startRuntime(bindingsWith(portFactory(FAKE_ENV)), ['chunk-embed']);
    await runtime.start();
    const { core, source } = queuedCore();

    const task = await newTask(core, 'Task via the runtime');
    await waitFor(async () => (await chunksOf(task.id)).length > 0, { timeoutMs: 20_000, description: 'the chunks of the task' });
    await core.addComment(fx.ctx, task.id, { bodyMd: 'Comment that goes into the chunk' }, key());
    expect((await core.getTask(fx.ctx, task.id)).revision).toBe(task.revision);
    await waitFor(async () => (await chunksOf(task.id)).some((row) => row.text.includes('Comment that goes into the chunk')), {
      timeoutMs: 20_000,
      description: 'the chunk with the comment',
    });

    const doc = await newDoc(core, 'Text of the doc at the start');
    await waitFor(async () => (await chunksOf(doc.id)).length > 0, { timeoutMs: 20_000, description: 'the chunks of the doc' });
    const store = createCollabStore(testDb.db, () => Promise.resolve(), source, 0);
    await store.publishProjection({ workspaceId: WorkspaceId.parse(fx.workspaceId), docItemId: DocId.parse(doc.id), revision: 2, projectionMd: 'Projection published by collab', blocksJson: null, serializerVersion: 1 });
    await waitFor(async () => (await chunksOf(doc.id)).some((row) => row.text.includes('Projection published by collab')), {
      timeoutMs: 20_000,
      description: 'the chunk of the new projection',
    });

    for (const row of [...(await chunksOf(task.id)), ...(await chunksOf(doc.id))]) {
      expect(row.dims).toBe(64);
      expect(row.trace_id).toMatch(/^[0-9a-f]{32}$/);
    }
  }, 60_000);
});

describe('[worker:reindex-at-startup] reindexing on startup', () => {
  it('[worker:reindex-at-startup] on startup, the tick syncs the spaces and reindexes what was deferred', async () => {
    const task = await newTask(plain, 'Late');
    const doc = await newDoc(plain, 'Late doc');
    expect(await chunksOf(task.id)).toEqual([]);

    const runtime = startRuntime(bindingsWith(portFactory(FAKE_ENV)), ['reindex'], true);
    await runtime.start();
    await waitFor(async () => (await chunksOf(task.id)).length > 0 && (await chunksOf(doc.id)).length > 0, {
      timeoutMs: 30_000,
      description: 'the sweep publishes the task and the doc',
    });
    expect((await chunksOf(task.id))[0]?.dims).toBe(64);
    const spaces = await testDb.pool.query<{ provider: string; retired: boolean }>(
      'SELECT provider, retired_at IS NOT NULL AS retired FROM embedding_spaces WHERE workspace_id = $1 ORDER BY provider',
      [fx.workspaceId],
    );
    expect(spaces.rows).toEqual([
      { provider: 'fake', retired: false },
      { provider: 'fake_local', retired: false },
    ]);
  }, 60_000);
});
