import { createAiRuntime, readAiEnv, type AiProviderEntry, type AiRuntime } from '@physalis/ai';
import { createCore, type ApiCore } from '@physalis/core';
import { startTelemetry, type TelemetryHandle } from '@physalis/telemetry';
import { createAttachment, insertChunkRow, insertFileRow, openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { InMemoryLogRecordExporter } from '@opentelemetry/sdk-logs';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../../app.ts';
import { partsStep, readSse, scriptedAiRuntime, type LanguageModelV4StreamPart } from '../../../test-kit/chat-kit.ts';
import { createClient, createQueryEmbeddingPort, loginOverHttp } from '../../../test-kit/contract-kit.ts';
import { asAiResolver, memoryLogger, movableClock, TEST_CONFIG } from '../../../test-kit/fake-core.ts';

class KeptSpans extends InMemorySpanExporter {
  override shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

class KeptLogs extends InMemoryLogRecordExporter {
  override shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

const SENTINEL = `Sentinel${randomUUID().replaceAll('-', '')}`;
const CLOUD_KEY = `sk-cloud-${randomUUID()}`;
const clock = movableClock(new Date());
const spanExporter = new KeptSpans();
const logExporter = new KeptLogs();
const logs = memoryLogger();
const langfuseBodies: string[] = [];

let telemetry: TelemetryHandle;
let langfuse: Server;
let testDb: TestDb;
let aurora: SeededWorkspace;
let token: string;

const received = new Map<string, string[]>();
const record = (provider: string, text: string) => received.set(provider, [...(received.get(provider) ?? []), text]);

function spyEverything(base: AiRuntime): AiRuntime {
  const wrapped = (entry: AiProviderEntry): AiProviderEntry => ({
    id: entry.id,
    name: entry.name,
    kind: entry.kind,
    unavailable: entry.unavailable,
    limitMicros: entry.limitMicros,
    models: entry.models,
    languageModel: async (modelId) => {
      const model = await entry.languageModel(modelId);
      return {
        ...model,
        doGenerate: (options) => {
          record(entry.id, JSON.stringify(options.prompt));
          return model.doGenerate(options);
        },
        doStream: (options) => {
          record(entry.id, JSON.stringify(options.prompt));
          return model.doStream(options);
        },
      };
    },
    embeddingModel: async (modelId) => {
      const model = await entry.embeddingModel(modelId);
      return {
        ...model,
        doEmbed: (options) => {
          record(entry.id, JSON.stringify(options.values));
          return model.doEmbed(options);
        },
      };
    },
    toJSON: () => entry.toJSON(),
  });
  const providers = base.providers.map(wrapped);
  return { mode: base.mode, limits: base.limits, appModels: base.appModels, providers, provider: (id) => providers.find((entry) => entry.id === id), loadSdk: () => base.loadSdk() };
}

const aiEnv = readAiEnv({ AI_PROVIDER: 'fake', AI_MAX_STEPS: '10', ANTHROPIC_API_KEY: CLOUD_KEY });

function apiWith(ai: AiRuntime) {
  const core: ApiCore = createCore(testDb.db, { queryEmbedding: createQueryEmbeddingPort({ runtime: ai, env: aiEnv.embedding, log: logs.logger }) });
  const app = createApp({ core, ai: asAiResolver(ai), clock, config: TEST_CONFIG, logger: logs.logger });
  return { core, app, client: createClient(app, token) };
}

const key = () => randomUUID();

beforeAll(async () => {
  langfuse = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      langfuseBodies.push(`${request.url ?? ''}\n${JSON.stringify(request.headers)}\n${Buffer.concat(chunks).toString('utf8')}`);
      response.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    });
  });
  await new Promise<void>((resolve) => langfuse.listen(0, '127.0.0.1', resolve));
  const address = langfuse.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  telemetry = startTelemetry({
    serviceName: 'physalis-api-test',
    environment: 'test',
    otlpEndpoint: 'http://127.0.0.1:4318',
    enabled: true,
    spanExporter,
    logExporter,
    scheduledDelayMillis: 10,
    langfuse: { baseUrl: `http://127.0.0.1:${String(port)}`, publicKey: `pk-${randomUUID()}`, secretKey: `sk-${randomUUID()}` },
  });
  testDb = await openTestDb({ max: 20 });
  const plain = apiWith(createAiRuntime({ env: aiEnv }));
  token = await loginOverHttp(plain.app, 'dev@physalis.local', TEST_USER_PASSWORD);
  [aurora] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await telemetry.shutdown();
  await new Promise((resolve) => langfuse.close(resolve));
  await testDb.dispose();
});

const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 2, text: 2, reasoning: undefined } };
const toolStep = (toolName: string, input: unknown, id: string) =>
  partsStep([
    { type: 'stream-start', warnings: [] },
    { type: 'tool-call', toolCallId: id, toolName, input: JSON.stringify(input) },
    { type: 'finish', usage, finishReason: { unified: 'tool-calls', raw: 'tool_calls' } },
  ]);
const textStep = (text: string) => {
  const parts: LanguageModelV4StreamPart[] = [
    { type: 'stream-start', warnings: [] },
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: text },
    { type: 'text-end', id: 't' },
    { type: 'finish', usage, finishReason: { unified: 'stop', raw: 'stop' } },
  ];
  return partsStep(parts);
};

describe('[api:ai-local-only-sentinel] nothing from the local-only space reaches the cloud model', () => {
  it('[api:ai-local-only-sentinel] chat, AI in the app and search: the marker and the key do not reach the cloud nor leave in response, log, span or Langfuse', async () => {
    const ctx = { workspaceId: aurora.id, actorId: aurora.userActorId };
    const plain = apiWith(createAiRuntime({ env: aiEnv }));
    const localSpace = aurora.spaceIds[1];
    const localList = aurora.lists.find((list) => list.spaceId === localSpace);
    if (localList === undefined) throw new Error('the seed should have a list in the second space');
    await plain.core.setSpaceAiPolicy(ctx, localSpace, { aiPolicy: 'local_only' }, key());

    const task = (await plain.core.createTask(ctx, { listId: localList.id, title: `Neptune ${SENTINEL} title`, descriptionMd: `Description ${SENTINEL} confidential` }, key())).response;
    await plain.core.addComment(ctx, task.id, { bodyMd: `Comment ${SENTINEL}` }, key());
    const doc = (await plain.core.createDoc(ctx, { title: `Journal ${SENTINEL}`, location: { kind: 'space', id: localSpace }, contentMd: `Text ${SENTINEL} do doc` }, key())).response;
    const { item: file } = await insertFileRow(testDb.db, { workspaceId: aurora.id, authorActorId: aurora.userActorId, title: 'neptune.pdf', ref: `FILE-${String(Date.now() % 100000)}` });
    await testDb.pool.query("UPDATE files SET state = 'available', size_bytes = 10, sha256 = $2, available_at = now() WHERE item_id = $1", [file.id, 'e'.repeat(64)]);
    await createAttachment(testDb.db, { workspaceId: aurora.id, ownerItemId: task.id, ownerItemType: 'task', fileItemId: file.id, authorActorId: aurora.userActorId });
    const chunk = await insertChunkRow(testDb.db, { workspaceId: aurora.id, itemId: file.id, ordinal: 0, generation: 1, sourceRevision: 1, text: `File\n\nClause ${SENTINEL} of the file` });
    await testDb.pool.query("UPDATE chunks SET tsv = to_tsvector('physalis_pt'::regconfig, $2) WHERE id = $1", [chunk.id, `Clause ${SENTINEL} of the file`]);

    const steps = [
      toolStep('search', { query: 'Neptune' }, 'a'),
      toolStep('read_item', { ref: task.ref }, 'c'),
      toolStep('read_item', { ref: doc.ref }, 'd'),
      toolStep('read_item', { ref: file.ref }, 'e'),
      toolStep('list_tasks', { listId: localList.id }, 'f'),
      toolStep('get_context', { ref: task.ref, depth: 2 }, 'g'),
      textStep('I did not find.'),
      partsStep([{ type: 'stream-start', warnings: [] }, { type: 'error', error: new Error(`401 from the cloud with the key ${CLOUD_KEY}`) }]),
    ];
    const chat = apiWith(spyEverything(scriptedAiRuntime(createAiRuntime({ env: aiEnv }), steps)));
    const created = await chat.client.post(`/workspaces/${aurora.id}/chat/conversations`, key(), {});
    const { id: conversationId } = z.object({ id: z.string() }).parse(await created.json());
    const ask = (text: string) => ({ messageId: randomUUID(), text, context: [], provider: 'fake', model: 'fake-chat' });
    const send = (text: string) =>
      chat.app.request(`/workspaces/${aurora.id}/chat/conversations/${conversationId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(ask(text)),
      });
    const answered = await readSse(await send('Tell me about Neptune'));
    const failed = await readSse(await send('And again?'));
    expect(answered.events.at(-1)).toMatchObject({ type: 'done' });
    expect(failed.events.at(-1)).toMatchObject({ type: 'failed' });
    const refused = await chat.app.request(`/workspaces/${aurora.id}/chat/conversations/${conversationId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...ask('Summarize'), context: [{ kind: 'task', id: task.id }] }),
    });
    expect(refused.status).toBe(409);
    const cloudResponses = [answered.text, failed.text, await refused.text()];

    const actions = [
      await chat.client.post(`/workspaces/${aurora.id}/tasks/${task.id}/ai/description`, key(), {}),
      await chat.client.post(`/workspaces/${aurora.id}/tasks/${task.id}/ai/subtasks`, key(), {}),
      await chat.client.post(`/workspaces/${aurora.id}/lists/${localList.id}/ai/filter`, key(), { phrase: 'urgent tasks with no assignee', today: '2026-11-19' }),
    ];
    for (const action of actions) {
      const body = z.object({ provider: z.string() }).parse(await action.json());
      expect(body.provider).toBe('fake_local');
    }

    const search = await chat.client.get(`/workspaces/${aurora.id}/search?q=Neptune`);
    expect(search.status).toBe(200);
    cloudResponses.push(JSON.stringify(Object.fromEntries(search.headers)));

    await telemetry.shutdown();

    const cloud = (received.get('fake') ?? []).join('\n');
    expect(cloud).not.toBe('');
    expect(cloud).not.toContain(SENTINEL);
    expect((received.get('fake_local') ?? []).join('\n')).toContain(SENTINEL);

    const everything = [
      ...cloudResponses,
      logs.text(),
      JSON.stringify(logExporter.getFinishedLogRecords().map((record) => ({ body: record.body, attributes: record.attributes }))),
      JSON.stringify(spanExporter.getFinishedSpans().map((span) => ({ name: span.name, attributes: span.attributes, events: span.events, status: span.status }))),
      ...langfuseBodies,
    ].join('\n');
    expect(spanExporter.getFinishedSpans().some((span) => span.name === 'ai.generate')).toBe(true);
    expect(langfuseBodies.some((body) => body.includes('ai.generate'))).toBe(true);
    for (const secret of [SENTINEL, CLOUD_KEY]) expect(everything).not.toContain(secret);
  });
});
