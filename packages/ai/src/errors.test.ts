import { describe, expect, it } from 'vitest';
import { AI_CALL_ERROR_CODES, AiCallError, AiModelNotInCatalogError, classifyFailure } from './errors.ts';

const idle = { timedOut: false, aborted: false };

describe('AI call failures', () => {
  it('[ai:key-out-of-log] the error has only the code and a fixed message, without `cause`', () => {
    for (const code of AI_CALL_ERROR_CODES) {
      const error = new AiCallError(code);
      expect(error.code).toBe(code);
      expect(error.message).toBe(`AI call failed: ${code}`);
      expect(error.cause).toBeUndefined();
      expect(error.name).toBe('AiCallError');
    }
    expect(new AiModelNotInCatalogError().message).toBe('model outside the provider catalog or of another kind');
  });

  it('[ai:key-out-of-log] the HTTP status decides the code: 401 and 403 authentication, 429 limit, 408 and 5xx unavailable, the rest provider error', () => {
    const codeOf = (error: unknown) => classifyFailure(error, idle).code;
    expect(codeOf({ statusCode: 401 })).toBe('provider_auth');
    expect(codeOf({ statusCode: 403 })).toBe('provider_auth');
    expect(codeOf({ statusCode: 429 })).toBe('provider_rate_limit');
    expect(codeOf({ statusCode: 408 })).toBe('provider_unavailable');
    expect(codeOf({ statusCode: 500 })).toBe('provider_unavailable');
    expect(codeOf({ statusCode: 503 })).toBe('provider_unavailable');
    expect(codeOf({ statusCode: 400 })).toBe('provider_error');
    expect(codeOf({ statusCode: 404 })).toBe('provider_error');
    expect(codeOf({ statusCode: 499 })).toBe('provider_error');
  });

  it('[ai:key-out-of-log] a retryable network failure with no status is unavailable; anything else is a provider error', () => {
    const codeOf = (error: unknown) => classifyFailure(error, idle).code;
    expect(codeOf({ isRetryable: true })).toBe('provider_unavailable');
    expect(codeOf({ isRetryable: false })).toBe('provider_error');
    expect(codeOf(new Error('sk-secret'))).toBe('provider_error');
    expect(codeOf('text')).toBe('provider_error');
    expect(codeOf(null)).toBe('provider_error');
    expect(codeOf({ statusCode: 'broken', isRetryable: true })).toBe('provider_error');
  });

  it('[ai:key-out-of-log] the deadline and the abort win over what the SDK said, and an error that already has the type passes through as it is', () => {
    expect(classifyFailure({ statusCode: 401 }, { timedOut: true, aborted: false }).code).toBe('timeout');
    expect(classifyFailure({ statusCode: 401 }, { timedOut: true, aborted: true }).code).toBe('timeout');
    expect(classifyFailure({ statusCode: 401 }, { timedOut: false, aborted: true }).code).toBe('aborted');
    const own = new AiCallError('provider_unavailable');
    expect(classifyFailure(own, { timedOut: true, aborted: true })).toBe(own);
  });
});
