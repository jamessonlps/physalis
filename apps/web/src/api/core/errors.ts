import { m } from '@physalis/i18n';
import {
  ErrorResponse,
  type ConnectionScope,
  type AiFailure,
  type ErrorCode,
  type ConflictReason,
  type DomainResource,
  type ValidationIssue,
} from '@physalis/contracts';

export type ApiErrorKind =
  | 'unauthenticated'
  | 'forbidden'
  | 'not-found'
  | 'conflict'
  | 'validation'
  | 'rate-limited'
  | 'rejected'
  | 'unavailable'
  | 'invalid-response';

const MESSAGES: Record<ApiErrorKind, string> = {
  unauthenticated: m.errors.unauthenticated,
  forbidden: m.errors.forbidden,
  'not-found': m.errors.notFound,
  conflict: m.errors.conflict,
  validation: m.errors.validation,
  'rate-limited': m.errors.rateLimited,
  rejected: m.errors.rejected,
  unavailable: m.errors.unavailable,
  'invalid-response': m.errors.invalidResponse,
};

export interface ApiErrorInit {
  kind: ApiErrorKind;
  code?: ErrorCode | null;
  status: number | null;
  traceId: string | null;
  reason?: ConflictReason | null;
  issues?: ValidationIssue[];
  resource?: DomainResource | null;
  scope?: ConnectionScope | null;
  aiFailure?: AiFailure | null;
  retryAfterSeconds?: number | null;
  cause?: unknown;
}

export class ApiError extends Error {
  override readonly name = 'ApiError';
  readonly kind: ApiErrorKind;
  readonly code: ErrorCode | null;
  readonly status: number | null;
  readonly traceId: string | null;
  readonly reason: ConflictReason | null;
  readonly issues: ValidationIssue[];
  readonly resource: DomainResource | null;
  readonly scope: ConnectionScope | null;
  readonly aiFailure: AiFailure | null;
  readonly retryAfterSeconds: number | null;

  constructor(init: ApiErrorInit) {
    super(MESSAGES[init.kind], init.cause === undefined ? undefined : { cause: init.cause });
    this.kind = init.kind;
    this.code = init.code ?? null;
    this.status = init.status;
    this.traceId = init.traceId;
    this.reason = init.reason ?? null;
    this.issues = init.issues ?? [];
    this.resource = init.resource ?? null;
    this.scope = init.scope ?? null;
    this.aiFailure = init.aiFailure ?? null;
    this.retryAfterSeconds = init.retryAfterSeconds ?? null;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

function kindOfStatus(status: number, code: ErrorCode | null): ApiErrorKind {
  if (code === 'ai_failed') return 'rejected';
  switch (status) {
    case 401:
      return 'unauthenticated';
    case 403:
      return 'forbidden';
    case 404:
      return 'not-found';
    case 409:
      return 'conflict';
    case 422:
      return 'validation';
    case 429:
      return 'rate-limited';
    default:
      return status >= 500 ? 'unavailable' : 'rejected';
  }
}

export function retryAfterSecondsOf(header: string | null, now: Date): number | null {
  if (header === null || header.trim() === '') return null;
  const value = header.trim();
  if (/^\d+$/.test(value)) return Number(value);
  const at = Date.parse(value);
  if (Number.isNaN(at)) return null;
  return Math.max(0, Math.ceil((at - now.getTime()) / 1000));
}

async function jsonOrUndefined(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text === '') return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return undefined;
  }
}

export async function apiErrorFromResponse(response: Response, now: Date): Promise<ApiError> {
  const parsed = ErrorResponse.safeParse(await jsonOrUndefined(response));
  const body = parsed.success ? parsed.data.error : null;
  const details = body?.details;
  return new ApiError({
    kind: kindOfStatus(response.status, body?.code ?? null),
    code: body?.code ?? null,
    status: response.status,
    traceId: body?.traceId ?? response.headers.get('X-Trace-Id'),
    reason: details?.reason ?? null,
    issues: details?.issues ?? [],
    resource: details?.resource ?? null,
    scope: details?.scope ?? null,
    aiFailure: details?.aiFailure ?? null,
    retryAfterSeconds: retryAfterSecondsOf(response.headers.get('Retry-After'), now),
  });
}

export function networkError(cause: unknown): ApiError {
  return new ApiError({ kind: 'unavailable', status: null, traceId: null, cause });
}

export function invalidResponseError(response: Response, cause?: unknown): ApiError {
  return new ApiError({
    kind: 'invalid-response',
    status: response.status,
    traceId: response.headers.get('X-Trace-Id'),
    cause,
  });
}

export function isRetryable(error: unknown): boolean {
  return isApiError(error) && error.kind === 'unavailable';
}

export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  return failureCount < 2 && isRetryable(error);
}

export function logFieldsOf(error: ApiError, method: string) {
  return { method, status: error.status, kind: error.kind, reason: error.reason, traceId: error.traceId };
}

export type WriteFailure = { reason: 'not-found' } | { reason: 'failed'; traceId: string | null };

export function writeFailureOf(error: unknown): WriteFailure {
  if (!isApiError(error)) return { reason: 'failed', traceId: null };
  if (error.kind === 'not-found') return { reason: 'not-found' };
  return { reason: 'failed', traceId: error.traceId };
}
