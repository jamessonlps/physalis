import type {
  AiRelease,
  AiReservation,
  AiSettlement,
  ExecutionContextInput,
  ReleaseAiCallInput,
  ReserveAiCallInput,
  SettleAiCallInput,
} from '@physalis/contracts';
import type { ConfiguredEmbeddingSpaces } from '../domain/chunking.ts';

export interface EmbeddingSpaceConfig {
  readonly provider: string;
  readonly model: string;
  readonly dimension: number;
}

export interface EmbeddingScope {
  readonly context: ExecutionContextInput;
  readonly spaceIds: readonly string[];
  readonly signal?: AbortSignal;
}

export interface EmbeddingPort {
  readonly spaces: ConfiguredEmbeddingSpaces<EmbeddingSpaceConfig>;
  readonly embed: (texts: readonly string[], space: EmbeddingSpaceConfig, scope: EmbeddingScope) => Promise<readonly (readonly number[])[]>;
}

export interface EmbeddingBudget {
  reserveAiCall(context: ExecutionContextInput, input: ReserveAiCallInput, now: Date): Promise<AiReservation>;
  settleAiCall(context: ExecutionContextInput, usageId: string, input: SettleAiCallInput, now: Date): Promise<AiSettlement>;
  releaseAiCall(context: ExecutionContextInput, usageId: string, input: ReleaseAiCallInput, now: Date): Promise<AiRelease>;
}

export type EmbeddingPortFactory = (budget: EmbeddingBudget) => EmbeddingPort;
