import { createAiRuntime, fakeEmbedding, readAiEnv } from '@physalis/ai';
import type { ReserveAiCallInput } from '@physalis/contracts';
import type { EmbeddingBudget } from '@physalis/core';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createQueryEmbeddingPort, QueryEmbeddingDimensionError } from './query-embedding.ts';

const context = { workspaceId: randomUUID(), actorId: randomUUID() };
const NOW = new Date('2026-11-19T12:00:00.000Z');

function memoryBudget() {
  const reserved: ReserveAiCallInput[] = [];
  const released: string[] = [];
  const budget: EmbeddingBudget = {
    reserveAiCall: (_context, input) => {
      reserved.push(input);
      return Promise.resolve({ usageId: input.callId, provider: input.provider, day: '2026-11-19', reservedMicros: input.estimateMicros, expiresAt: '2026-11-19T12:03:00.000Z' });
    },
    settleAiCall: (_context, usageId, input) => Promise.resolve({ usageId, state: 'settled', chargedMicros: input.costMicros }),
    releaseAiCall: (_context, usageId, input) => {
      released.push(input.errorCode);
      return Promise.resolve({ usageId, state: 'released' });
    },
  };
  return { budget, reserved, released };
}

function collectingLog() {
  const lines: { fields: Record<string, unknown>; message: string }[] = [];
  return { lines, warn: (fields: Record<string, unknown>, message: string) => lines.push({ fields, message }) };
}

describe('[api:search-guarded-query] the embedding port of the search query', () => {
  it('[api:search-guarded-query] the query goes in a guarded call with feature search, empty scope and the vector of the provider', async () => {
    const env = readAiEnv({ AI_PROVIDER: 'fake' });
    const { budget, reserved } = memoryBudget();
    const log = collectingLog();
    const port = createQueryEmbeddingPort({ runtime: createAiRuntime({ env }), env: env.embedding, log, now: () => NOW })(budget);
    expect(port.spaces).toEqual({
      cloud: { provider: 'fake', model: 'fake-embedding', dimension: 64 },
      local: { provider: 'fake_local', model: 'fake-local-embedding', dimension: 64 },
    });
    const cloud = port.spaces.cloud;
    if (cloud === null) throw new Error('no cloud space');

    const vectors = await port.embed(['domestic feline'], cloud, { context, spaceIds: [], signal: new AbortController().signal });

    expect(vectors).toEqual([fakeEmbedding('domestic feline')]);
    expect(reserved.map((input) => [input.provider, input.model, input.feature, input.scopeSpaceIds])).toEqual([['fake', 'fake-embedding', 'search', []]]);
    expect(log.lines).toEqual([]);
    expect(await port.embed(['another'], cloud, { context, spaceIds: [] })).toEqual([fakeEmbedding('another')]);
  });

  it('[api:search-guarded-query] the aborted signal reaches the call: it gives up and releases the reservation', async () => {
    const env = readAiEnv({ AI_PROVIDER: 'fake' });
    const { budget, reserved, released } = memoryBudget();
    const port = createQueryEmbeddingPort({ runtime: createAiRuntime({ env }), env: env.embedding, log: collectingLog() })(budget);
    const cloud = port.spaces.cloud;
    if (cloud === null) throw new Error('no cloud space');
    const controller = new AbortController();
    controller.abort();
    await expect(port.embed(['feline'], cloud, { context, spaceIds: [], signal: controller.signal })).rejects.toThrow();
    expect(released.length).toBe(reserved.length);
  });

  it('[api:search-guarded-query] refuses a vector with the wrong dimension, without the query in the error', async () => {
    const env = readAiEnv({ AI_PROVIDER: 'fake' });
    const port = createQueryEmbeddingPort({ runtime: createAiRuntime({ env }), env: env.embedding, log: collectingLog() })(memoryBudget().budget);
    const failure = port.embed(['secret query'], { provider: 'fake_local', model: 'fake-local-embedding', dimension: 32 }, { context, spaceIds: [] });
    await expect(failure).rejects.toBeInstanceOf(QueryEmbeddingDimensionError);
    await expect(failure).rejects.toMatchObject({ code: 'embedding_dimension' });
    await expect(failure).rejects.toThrow(/^the provider vector does not have the dimension of the embedding space$/);
  });

  it('[api:search-guarded-query] a space whose provider is unavailable is left out, with a warning carrying only the provider id; with no model, no space', () => {
    const env = readAiEnv({ AI_EMBEDDING_MODEL: 'openai/text-embedding-3-small', AI_EMBEDDING_LOCAL_MODEL: 'ollama/nomic-embed-text' });
    const log = collectingLog();
    const port = createQueryEmbeddingPort({ runtime: createAiRuntime({ env }), env: env.embedding, log })(memoryBudget().budget);
    expect(port.spaces).toEqual({ cloud: null, local: null });
    expect(log.lines).toEqual([
      { fields: { provider: 'openai' }, message: 'embedding provider unavailable' },
      { fields: { provider: 'ollama' }, message: 'embedding provider unavailable' },
    ]);
    const none = readAiEnv({});
    expect(createQueryEmbeddingPort({ runtime: createAiRuntime({ env: none }), env: { cloud: null, local: null }, log })(memoryBudget().budget).spaces).toEqual({ cloud: null, local: null });
  });
});
