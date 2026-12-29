import type { EvalEmbeddingSpace } from '@physalis/contracts';
import { EMBEDDING_METRIC, PREPARATION_VERSION } from '@physalis/core';

export function brainVersionOf(space: EvalEmbeddingSpace | null): string {
  const embedding = space === null ? 'none' : `${space.provider}/${space.model}/${String(space.dimension)}/${EMBEDDING_METRIC}`;
  return `preparation=${String(PREPARATION_VERSION)};embedding=${embedding}`;
}

export function p95(latenciesMs: readonly number[]): number | null {
  if (latenciesMs.length === 0) return null;
  const sorted = [...latenciesMs].sort((a, b) => a - b);
  return Math.round(Math.max(...sorted.slice(0, Math.ceil(0.95 * sorted.length))));
}
