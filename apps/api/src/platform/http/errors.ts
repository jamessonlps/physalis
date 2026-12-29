import { AiCallError, AiModelNotInCatalogError, AiOutputError } from '@physalis/ai';
import type { AiFailure, ConflictReason, DomainError, ErrorCode, ErrorDetails, ErrorResponse } from '@physalis/contracts';
import { DomainFailure, issuesFromZod, PersistenceError, SecretsUnavailableError, StorageFailure, type StorageFailureKind } from '@physalis/core';
import type { Context, ValidationTargets } from 'hono';
import type { z } from 'zod';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppEnv } from '../deps.ts';

export interface ErrorMapping {
  readonly status: ContentfulStatusCode;
  readonly code: ErrorCode;
  readonly message: string;
  readonly details?: ErrorDetails;
}

const CONFLICT_MESSAGES: Record<ConflictReason, string> = {
  idempotency: 'The idempotency key was already used with a different request.',
  revision: 'The expected revision is not the current one.',
  order: 'The requested neighbors are no longer in that order in the column.',
  backup_service_unavailable: 'The backup service has not published the key that seals the destination secret yet.',
  ai_daily_limit: 'The daily spending cap of this AI provider was reached.',
  ai_too_many_calls: 'Too many AI calls are in progress for this provider.',
  ai_policy_local_only: 'A space in the context is local-only and cannot go to a cloud provider.',
  ai_reservation_released: 'The reservation of this AI call was already released.',
};

export function mapDomainError(error: DomainError): ErrorMapping {
  switch (error.kind) {
    case 'not_found':
      return { status: 404, code: 'not_found', message: 'Not found.', details: { resource: error.resource } };
    case 'forbidden':
      return error.scope === undefined
        ? { status: 403, code: 'forbidden', message: 'You do not have permission for this operation.' }
        : { status: 403, code: 'forbidden', message: 'The connection does not have the permission this write needs.', details: { scope: error.scope } };
    case 'conflict':
      return {
        status: 409,
        code: 'conflict',
        message: CONFLICT_MESSAGES[error.reason],
        details: { reason: error.reason },
      };
    case 'validation':
      return { status: 422, code: 'validation', message: 'The request has invalid fields.', details: { issues: error.issues } };
  }
}

type MappingWith<S extends ContentfulStatusCode> = ErrorMapping & { readonly status: S };

export const UNAUTHENTICATED: MappingWith<401> = { status: 401, code: 'unauthenticated', message: 'Sign in to continue.' };
export const INVALID_CREDENTIALS: MappingWith<401> = { status: 401, code: 'unauthenticated', message: 'Wrong email or password.' };
export const TOO_MANY_LOGIN_ATTEMPTS: MappingWith<429> = {
  status: 429,
  code: 'rate_limited',
  message: 'Too many sign-in attempts. Try again later.',
};
export const TOO_MANY_PASSWORD_ATTEMPTS: MappingWith<429> = {
  status: 429,
  code: 'rate_limited',
  message: 'Too many attempts with the current password. Try again later.',
};
export const TOO_MANY_FIRST_ACCESS_ATTEMPTS: MappingWith<429> = {
  status: 429,
  code: 'rate_limited',
  message: 'Too many first-access attempts. Try again later.',
};
export const FIRST_ACCESS_DONE: MappingWith<404> = { status: 404, code: 'not_found', message: 'First access was already done.' };
export const ORIGIN_NOT_ALLOWED: MappingWith<403> = { status: 403, code: 'forbidden', message: 'Origin not allowed.' };
export const PAYLOAD_TOO_LARGE: MappingWith<413> = { status: 413, code: 'payload_too_large', message: 'The request body is over 1 MB.' };
export const UNSUPPORTED_MEDIA_TYPE: MappingWith<415> = {
  status: 415,
  code: 'unsupported_media_type',
  message: 'The request body must be application/json.',
};
export const NO_SUCH_ROUTE: MappingWith<404> = { status: 404, code: 'not_found', message: 'Route not found.' };
export const UNAVAILABLE: MappingWith<503> = { status: 503, code: 'unavailable', message: 'The database did not respond.' };
export const TOO_MANY_EVENT_STREAMS: MappingWith<429> = {
  status: 429,
  code: 'rate_limited',
  message: 'Too many event streams open. Try again later.',
};
export const EVENTS_UNAVAILABLE: MappingWith<503> = {
  status: 503,
  code: 'unavailable',
  message: 'The event channel is not available. Try again.',
};
export const FILE_TOO_LARGE: MappingWith<413> = { status: 413, code: 'payload_too_large', message: 'The file is over 25 MB.' };
export const FILE_LENGTH_MISMATCH: MappingWith<422> = {
  status: 422,
  code: 'validation',
  message: 'The file body has fewer bytes than the Content-Length.',
  details: { issues: [{ path: ['body'], code: 'length_mismatch' }] },
};
export const STORAGE_UNAVAILABLE: MappingWith<503> = {
  status: 503,
  code: 'storage_unavailable',
  message: 'The file storage did not respond. Try again.',
};

export const SECRETS_UNAVAILABLE: MappingWith<503> = {
  status: 503,
  code: 'unavailable',
  message: 'The secrets key is not configured on the server: run pnpm run prod:keys and restart.',
  details: { issues: [{ path: ['SECRETS_KEY'], code: 'secrets_unavailable' }] },
};

export class AiActionFailure extends Error {
  override readonly name = 'AiActionFailure';
  readonly failure: AiFailure;

  constructor(failure: AiFailure) {
    super(`AI action failure: ${failure}`);
    this.failure = failure;
  }
}

export function aiFailedMapping(failure: AiFailure): MappingWith<502> {
  return { status: 502, code: 'ai_failed', message: 'The AI could not answer. Nothing was changed.', details: { aiFailure: failure } };
}

export function aiFailureOf(error: unknown): AiFailure | null {
  if (error instanceof AiActionFailure) return error.failure;
  if (error instanceof AiOutputError) return 'invalid_output';
  if (error instanceof AiModelNotInCatalogError) return 'not_configured';
  if (error instanceof AiCallError && error.code !== 'aborted') return error.code;
  return null;
}

export const INTERNAL: MappingWith<500> = { status: 500, code: 'internal', message: 'Unexpected error. Try again.' };
export const INVALID_JSON: MappingWith<422> = {
  status: 422,
  code: 'validation',
  message: 'The request has invalid fields.',
  details: { issues: [{ path: ['body'], code: 'invalid_json' }] },
};

export function errorBody(mapping: ErrorMapping, traceId: string): ErrorResponse {
  const { code, message, details } = mapping;
  return { error: { code, message, traceId, ...(details === undefined ? {} : { details }) } };
}

export function errorResponse<S extends ContentfulStatusCode>(
  c: Context<AppEnv>,
  mapping: ErrorMapping & { readonly status: S },
) {
  return c.json(errorBody(mapping, c.get('traceId')), mapping.status);
}

export function errorType(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

function storageMapping(kind: StorageFailureKind): ErrorMapping {
  switch (kind) {
    case 'too_large':
      return FILE_TOO_LARGE;
    case 'length_mismatch':
      return FILE_LENGTH_MISMATCH;
    case 'unavailable':
      return STORAGE_UNAVAILABLE;
  }
}

export type ErrorMapper = (error: unknown) => ErrorMapping | null;

export function mappingOf(error: unknown, mappers: readonly ErrorMapper[] = []): ErrorMapping {
  if (error instanceof DomainFailure) return mapDomainError(error.error);
  if (error instanceof StorageFailure) return storageMapping(error.kind);
  if (error instanceof SecretsUnavailableError) return SECRETS_UNAVAILABLE;
  for (const mapper of mappers) {
    const mapped = mapper(error);
    if (mapped !== null) return mapped;
  }
  const aiFailure = aiFailureOf(error);
  if (aiFailure !== null) return aiFailedMapping(aiFailure);
  if (error instanceof HTTPException && error.status === 400) return INVALID_JSON;
  if (error instanceof HTTPException && error.status === 413) return PAYLOAD_TOO_LARGE;
  if (error instanceof HTTPException && error.status === 415) return UNSUPPORTED_MEDIA_TYPE;
  return INTERNAL;
}

export function errorLogFields(error: unknown): { error_type: string; sqlstate?: string } {
  if (error instanceof PersistenceError && error.code !== undefined) {
    return { error_type: errorType(error), sqlstate: error.code };
  }
  return { error_type: errorType(error) };
}

const TARGET_ROOT: Record<keyof ValidationTargets, string> = {
  json: 'body',
  form: 'body',
  query: 'query',
  param: 'path',
  header: 'header',
  cookie: 'cookie',
};

export function validationMapping(
  target: keyof ValidationTargets,
  issues: readonly z.core.$ZodIssue[],
): MappingWith<422> {
  return {
    status: 422,
    code: 'validation',
    message: 'The request has invalid fields.',
    details: { issues: issuesFromZod(issues, [TARGET_ROOT[target]]) },
  };
}
