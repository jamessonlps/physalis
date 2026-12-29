import { z } from 'zod';

export const AI_CALL_ERROR_CODES = ['provider_auth', 'provider_rate_limit', 'provider_unavailable', 'timeout', 'aborted', 'provider_error'] as const;
export type AiCallErrorCode = (typeof AI_CALL_ERROR_CODES)[number];

export class AiCallError extends Error {
  override readonly name = 'AiCallError';
  readonly code: AiCallErrorCode;

  constructor(code: AiCallErrorCode) {
    super(`AI call failed: ${code}`);
    this.code = code;
  }
}

export class AiFailedAfterUsage extends AiCallError {
  readonly callId: string;
  readonly costMicros: number;

  constructor(code: AiCallErrorCode, callId: string, costMicros: number) {
    super(code);
    this.callId = callId;
    this.costMicros = costMicros;
  }
}

export class AiModelNotInCatalogError extends Error {
  override readonly name = 'AiModelNotInCatalogError';

  constructor() {
    super('model outside the provider catalog or of another kind');
  }
}

export class AiOutputError extends Error {
  override readonly name = 'AiOutputError';
  readonly code = 'invalid_output';

  constructor() {
    super('the model response does not follow the requested format');
  }
}

const HttpFailure = z.object({ statusCode: z.number().int().optional(), isRetryable: z.boolean().optional() }).catch({});

export interface AbortState {
  readonly timedOut: boolean;
  readonly aborted: boolean;
}

export function classifyFailure(error: unknown, state: AbortState): AiCallError {
  if (error instanceof AiCallError) return error;
  if (state.timedOut) return new AiCallError('timeout');
  if (state.aborted) return new AiCallError('aborted');
  const { statusCode, isRetryable } = HttpFailure.parse(error);
  if (statusCode === 401 || statusCode === 403) return new AiCallError('provider_auth');
  if (statusCode === 429) return new AiCallError('provider_rate_limit');
  if (statusCode === 408 || (statusCode !== undefined && statusCode >= 500)) return new AiCallError('provider_unavailable');
  if (statusCode === undefined && isRetryable === true) return new AiCallError('provider_unavailable');
  return new AiCallError('provider_error');
}
