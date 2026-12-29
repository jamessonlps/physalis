import { createAiRuntime, fakeEmbedding, readAiEnv } from '@physalis/ai';
import type { ReserveAiCallInput } from '@physalis/contracts';
import type { EmbeddingBudget } from '@physalis/core';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createEmbeddingPort, EMBEDDING_BATCH_SIZE, EmbeddingDimensionError } from './embedding.ts';

const context = { workspaceId: randomUUID(), actorId: randomUUID() };
const SPACE_ID = randomUUID();
const NOW = new Date('2026-11-18T12:00:00.000Z');

function memoryBudget() {
  const reserved: ReserveAiCallInput[] = [];
  const settled: number[] = [];
  const budget: EmbeddingBudget = {
    reserveAiCall: (_context, input) => {
      reserved.push(input);
      return Promise.resolve({ usageId: input.callId, provider: input.provider, day: '2026-11-18', reservedMicros: input.estimateMicros, expiresAt: '2026-11-18T12:03:00.000Z' });
    },
    settleAiCall: (_context, usageId, input) => {
      settled.push(input.inputTokens);
      return Promise.resolve({ usageId, state: 'settled', chargedMicros: input.costMicros });
    },
    releaseAiCall: (_context, usageId) => Promise.resolve({ usageId, state: 'released' }),
  };
  return { budget, reserved, settled };
}

function collectingLog() {
  const lines: { fields: Record<string, unknown>; message: string }[] = [];
  return { lines, warn: (fields: Record<string, unknown>, message: string) => lines.push({ fields, message }) };
}

describe('[worker:guarded-embedder] the worker embedding port', () => {
  it('[worker:guarded-embedder] each batch of up to 64 texts is a guarded call with the embedding feature and the space scope', async () => {
    const env = readAiEnv({ AI_PROVIDER: 'fake' });
    const { budget, reserved, settled } = memoryBudget();
    const log = collectingLog();
    const port = createEmbeddingPort({ runtime: createAiRuntime({ env }), env: env.embedding, budget, log, now: () => NOW });
    expect(port.spaces).toEqual({
      cloud: { provider: 'fake', model: 'fake-embedding', dimension: 64 },
      local: { provider: 'fake_local', model: 'fake-local-embedding', dimension: 64 },
    });

    const texts = Array.from({ length: EMBEDDING_BATCH_SIZE * 2 + 2 }, (_, i) => `text ${String(i)}`);
    const cloud = port.spaces.cloud;
    if (cloud === null) throw new Error('no cloud space');
    const vectors = await port.embed(texts, cloud, { context, spaceIds: [SPACE_ID] });

    expect(vectors).toHaveLength(texts.length);
    expect(vectors[0]).toEqual(fakeEmbedding('text 0'));
    expect(vectors.at(-1)).toEqual(fakeEmbedding(`text ${String(texts.length - 1)}`));
    expect(reserved.map((input) => [input.provider, input.providerKind, input.model, input.feature, input.scopeSpaceIds])).toEqual(
      Array.from({ length: 3 }, () => ['fake', 'cloud', 'fake-embedding', 'embedding', [SPACE_ID]]),
    );
    expect(settled).toHaveLength(3);
    expect(log.lines).toEqual([]);
  });

  it('[worker:guarded-embedder] rejects a vector with the wrong dimension, without the text in the error', async () => {
    const env = readAiEnv({ AI_PROVIDER: 'fake' });
    const { budget } = memoryBudget();
    const port = createEmbeddingPort({ runtime: createAiRuntime({ env }), env: env.embedding, budget, log: collectingLog() });
    const failure = port.embed(['secret text of the chunk'], { provider: 'fake_local', model: 'fake-local-embedding', dimension: 32 }, { context, spaceIds: [] });
    await expect(failure).rejects.toBeInstanceOf(EmbeddingDimensionError);
    await expect(failure).rejects.toMatchObject({ code: 'embedding_dimension' });
    await expect(failure).rejects.toThrow(/^the vector from the provider does not have the dimension of the embedding space$/);
  });

  it('[worker:guarded-embedder] a space whose provider is unavailable is left out of the configured ones, with a warning that carries only the provider id', () => {
    const env = readAiEnv({ AI_EMBEDDING_MODEL: 'openai/text-embedding-3-small', AI_EMBEDDING_LOCAL_MODEL: 'ollama/nomic-embed-text' });
    const log = collectingLog();
    const port = createEmbeddingPort({ runtime: createAiRuntime({ env }), env: env.embedding, budget: memoryBudget().budget, log });
    expect(port.spaces).toEqual({ cloud: null, local: null });
    expect(log.lines).toEqual([
      { fields: { provider: 'openai' }, message: 'embedding provider unavailable' },
      { fields: { provider: 'ollama' }, message: 'embedding provider unavailable' },
    ]);

    const available = readAiEnv({ OPENAI_API_KEY: `key-${randomUUID()}`, AI_EMBEDDING_MODEL: 'openai/text-embedding-3-small' });
    const ok = createEmbeddingPort({ runtime: createAiRuntime({ env: available }), env: available.embedding, budget: memoryBudget().budget, log });
    expect(ok.spaces.cloud).toEqual({ provider: 'openai', model: 'text-embedding-3-small', dimension: 1536 });

    const foreign = createEmbeddingPort({ runtime: createAiRuntime({ env: available }), env: readAiEnv({ AI_PROVIDER: 'fake' }).embedding, budget: memoryBudget().budget, log });
    expect(foreign.spaces).toEqual({ cloud: null, local: null });
  });
});
