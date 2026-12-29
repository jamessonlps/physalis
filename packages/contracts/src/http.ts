import './zod-runtime.ts';
import { z } from 'zod';
import { ConnectionScope } from './agents.ts';
import { ConflictReason, DomainResource, ValidationIssue } from './errors.ts';

export const ERROR_CODES = [
  'not_found',
  'forbidden',
  'conflict',
  'validation',
  'unauthenticated',
  'payload_too_large',
  'unsupported_media_type',
  'rate_limited',
  'unavailable',
  'storage_unavailable',
  'ai_failed',
  'internal',
] as const;
export const ErrorCode = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const AI_FAILURES = ['provider_auth', 'provider_rate_limit', 'provider_unavailable', 'timeout', 'provider_error', 'not_configured', 'invalid_output'] as const;
export const AiFailure = z.enum(AI_FAILURES);
export type AiFailure = z.infer<typeof AiFailure>;

export const ErrorDetails = z.object({
  resource: DomainResource.optional(),
  reason: ConflictReason.optional(),
  scope: ConnectionScope.optional(),
  issues: z.array(ValidationIssue).optional(),
  aiFailure: AiFailure.optional(),
});
export type ErrorDetails = z.infer<typeof ErrorDetails>;

export const ErrorBody = z.object({
  code: ErrorCode,
  message: z.string().min(1),
  traceId: z.string().regex(/^[0-9a-f]{32}$/),
  details: ErrorDetails.optional(),
});
export type ErrorBody = z.infer<typeof ErrorBody>;

export const ErrorResponse = z.object({ error: ErrorBody });
export type ErrorResponse = z.infer<typeof ErrorResponse>;

export const HealthResponse = z.object({ status: z.literal('ok') });
export type HealthResponse = z.infer<typeof HealthResponse>;

export const HealthReadyResponse = z.object({ status: z.literal('ok'), database: z.literal('ok') });
export type HealthReadyResponse = z.infer<typeof HealthReadyResponse>;
