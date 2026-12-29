import { guardedCall, type AiEnv, type AiRuntime } from '@physalis/ai';
import { AiProviderId } from '@physalis/contracts';
import type { EmbeddingBudget, EmbeddingPort, EmbeddingSpaceConfig, JobLog } from '@physalis/core';

export const EMBEDDING_BATCH_SIZE = 64;

export class EmbeddingDimensionError extends Error {
  override readonly name = 'EmbeddingDimensionError';
  readonly code = 'embedding_dimension';

  constructor() {
    super('the vector from the provider does not have the dimension of the embedding space');
  }
}

export interface EmbeddingPortOptions {
  readonly runtime: AiRuntime;
  readonly env: AiEnv['embedding'];
  readonly budget: EmbeddingBudget;
  readonly log: Pick<JobLog, 'warn'>;
  readonly now?: () => Date;
}

function availableSpace(ref: AiEnv['embedding']['cloud'], runtime: AiRuntime, log: Pick<JobLog, 'warn'>): EmbeddingSpaceConfig | null {
  if (ref === null) return null;
  const entry = runtime.provider(ref.provider);
  if (entry === undefined || entry.unavailable !== null) {
    log.warn({ provider: ref.provider }, 'embedding provider unavailable');
    return null;
  }
  return { provider: ref.provider, model: ref.model, dimension: ref.dimension };
}

export function createEmbeddingPort(options: EmbeddingPortOptions): EmbeddingPort {
  const { runtime, budget, log } = options;
  return {
    spaces: { cloud: availableSpace(options.env.cloud, runtime, log), local: availableSpace(options.env.local, runtime, log) },
    embed: async (texts, space, scope) => {
      const provider = AiProviderId.parse(space.provider);
      const vectors: (readonly number[])[] = [];
      for (let start = 0; start < texts.length; start += EMBEDDING_BATCH_SIZE) {
        const batch = texts.slice(start, start + EMBEDDING_BATCH_SIZE);
        const outcome = await guardedCall({
          runtime,
          budget,
          context: scope.context,
          operation: 'embed',
          provider,
          model: space.model,
          feature: 'embedding',
          scopeSpaceIds: scope.spaceIds,
          inputCharacters: batch.reduce((sum, text) => sum + text.length, 0),
          ...(options.now === undefined ? {} : { now: options.now }),
          run: async ({ model, signal }) => {
            const sdk = await runtime.loadSdk();
            const result = await sdk.embedMany({ model, values: [...batch], abortSignal: signal, maxRetries: 0 });
            return { value: result.embeddings, usage: { inputTokens: result.usage.tokens, outputTokens: 0 } };
          },
        });
        for (const vector of outcome.value) {
          if (vector.length !== space.dimension) throw new EmbeddingDimensionError();
          vectors.push(vector);
        }
      }
      return vectors;
    },
  };
}
