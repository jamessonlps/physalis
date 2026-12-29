import { createHash } from 'node:crypto';
import type { EmbeddingPort, EmbeddingScope, EmbeddingSpaceConfig } from '@physalis/core';

export const FAKE_PORT_DIMENSION = 64;

export const FAKE_CLOUD_SPACE: EmbeddingSpaceConfig = { provider: 'fake', model: 'fake-embedding', dimension: FAKE_PORT_DIMENSION };
export const FAKE_LOCAL_SPACE: EmbeddingSpaceConfig = { provider: 'fake_local', model: 'fake-local-embedding', dimension: FAKE_PORT_DIMENSION };

export interface FakeEmbeddingCall {
  readonly texts: readonly string[];
  readonly space: EmbeddingSpaceConfig;
  readonly scope: EmbeddingScope;
}

export interface FakeEmbeddingOptions {
  readonly cloud?: EmbeddingSpaceConfig | null;
  readonly local?: EmbeddingSpaceConfig | null;
  readonly fail?: (call: FakeEmbeddingCall, index: number) => unknown;
  readonly vectorOf?: (text: string, space: EmbeddingSpaceConfig) => readonly number[] | undefined;
}

export interface FakeEmbeddingPort extends EmbeddingPort {
  readonly calls: FakeEmbeddingCall[];
  readonly attempts: () => number;
}

export function fakeVector(text: string, dimension: number): number[] {
  const vector: number[] = [];
  for (let index = 0; vector.length < dimension; index += 1) {
    const digest = createHash('sha256').update(`${String(index)}:${text}`, 'utf8').digest();
    for (const byte of digest) if (vector.length < dimension) vector.push((byte - 127.5) / 127.5);
  }
  return vector;
}

export function createFakeEmbeddingPort(options: FakeEmbeddingOptions = {}): FakeEmbeddingPort {
  const calls: FakeEmbeddingCall[] = [];
  let attempts = 0;
  return {
    spaces: { cloud: options.cloud === undefined ? FAKE_CLOUD_SPACE : options.cloud, local: options.local === undefined ? FAKE_LOCAL_SPACE : options.local },
    calls,
    attempts: () => attempts,
    embed: (texts, space, scope) => {
      const call = { texts: [...texts], space, scope };
      const index = attempts;
      attempts += 1;
      const failure = options.fail?.(call, index);
      if (failure !== undefined) return Promise.reject(failure instanceof Error ? failure : new Error('injected failure'));
      calls.push(call);
      return Promise.resolve(texts.map((text) => options.vectorOf?.(text, space) ?? fakeVector(text, space.dimension)));
    },
  };
}
