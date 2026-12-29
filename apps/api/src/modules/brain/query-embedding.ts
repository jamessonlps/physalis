import { guardedCall, type AiEnv, type AiRuntime } from '@physalis/ai';
import { AiProviderId } from '@physalis/contracts';
import type { EmbeddingPortFactory, EmbeddingSpaceConfig } from '@physalis/core';

export class QueryEmbeddingDimensionError extends Error {
  override readonly name = 'QueryEmbeddingDimensionError';
  readonly code = 'embedding_dimension';

  constructor() {
    super('the provider vector does not have the dimension of the embedding space');
  }
}

export interface QueryEmbeddingOptions {
  readonly runtime: AiRuntime;
  readonly env: AiEnv['embedding'];
  readonly log: { warn(fields: Record<string, unknown>, message: string): void };
  readonly now?: () => Date;
}

function availableSpace(ref: AiEnv['embedding']['cloud'], runtime: AiRuntime, log: QueryEmbeddingOptions['log']): EmbeddingSpaceConfig | null {
  if (ref === null) return null;
  const entry = runtime.provider(ref.provider);
  if (entry === undefined || entry.unavailable !== null) {
    log.warn({ provider: ref.provider }, 'embedding provider unavailable');
    return null;
  }
  return { provider: ref.provider, model: ref.model, dimension: ref.dimension };
}

export function createQueryEmbeddingPort(options: QueryEmbeddingOptions): EmbeddingPortFactory {
  const { runtime, log } = options;
  return (budget) => ({
    spaces: { cloud: availableSpace(options.env.cloud, runtime, log), local: availableSpace(options.env.local, runtime, log) },
    embed: async (texts, space, scope) => {
      const outcome = await guardedCall({
        runtime,
        budget,
        context: scope.context,
        operation: 'embed',
        provider: AiProviderId.parse(space.provider),
        model: space.model,
        feature: 'search',
        scopeSpaceIds: scope.spaceIds,
        inputCharacters: texts.reduce((sum, text) => sum + text.length, 0),
        ...(scope.signal === undefined ? {} : { signal: scope.signal }),
        ...(options.now === undefined ? {} : { now: options.now }),
        run: async ({ model, signal }) => {
          const sdk = await runtime.loadSdk();
          const result = await sdk.embedMany({ model, values: [...texts], abortSignal: signal, maxRetries: 0 });
          return { value: result.embeddings, usage: { inputTokens: result.usage.tokens, outputTokens: 0 } };
        },
      });
      for (const vector of outcome.value) if (vector.length !== space.dimension) throw new QueryEmbeddingDimensionError();
      return outcome.value;
    },
  });
}
