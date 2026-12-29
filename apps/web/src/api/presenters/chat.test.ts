import { it, expect, describe } from 'vitest';

import { ApiError, type ApiErrorInit } from '../core/errors';
import { chatFailureOfStream, chatFailureOfCode, chatRefusalOf } from './chat';

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const RESETS_AT = '2026-11-20T03:00:00.000Z';

const apiError = (init: Partial<ApiErrorInit> & Pick<ApiErrorInit, 'kind'>) => new ApiError({ status: 422, traceId: TRACE, ...init });
const issue = (code: string, path: (string | number)[] = ['x']) => apiError({ kind: 'validation', code: 'validation', issues: [{ path, code }] });

describe('[web-api:chat-web-stream-failure] the stream failure', () => {
  it('[web-api:chat-web-stream-failure] becomes one of the screen’s four kinds, row by row of the table, with the limit numbers', () => {
    expect(chatFailureOfStream({ kind: 'limit', reason: 'ai_daily_limit', provider: 'anthropic', limitMicros: 5_000_000, resetsAt: RESETS_AT })).toEqual({
      kind: 'limit',
      providerId: 'anthropic',
      limit: '$5.00',
      resetsAt: RESETS_AT,
    });
    expect(chatFailureOfStream({ kind: 'limit', reason: 'ai_too_many_calls', provider: 'anthropic', limitMicros: 1, resetsAt: RESETS_AT })).toEqual({ kind: 'retry', reason: 'busy' });
    for (const code of ['provider_auth', 'not_configured'] as const) {
      expect(chatFailureOfStream({ kind: 'provider', provider: 'anthropic', code }), code).toEqual({ kind: 'setup' });
    }
    for (const code of ['provider_rate_limit', 'provider_unavailable', 'timeout', 'provider_error', 'invalid_output'] as const) {
      expect(chatFailureOfStream({ kind: 'provider', provider: 'anthropic', code }), code).toEqual({ kind: 'retry', reason: 'provider' });
    }
    expect(chatFailureOfStream({ kind: 'policy' })).toEqual({ kind: 'policy' });
    expect(chatFailureOfStream({ kind: 'interrupted' })).toEqual({ kind: 'retry', reason: 'interrupted' });
    expect(chatFailureOfStream({ kind: 'internal' })).toEqual({ kind: 'retry', reason: 'unexpected' });
  });
});

describe('[web-api:chat-web-saved-failure] the stored answer that failed', () => {
  const budgets = { anthropic: { limitMicros: 2_500_000, resetsAt: RESETS_AT } };

  it('[web-api:chat-web-saved-failure] the errorCode becomes the same kind as the stream; the day’s ceiling uses the answer provider’s budget and, without it, comes out without numbers', () => {
    expect(chatFailureOfCode('ai_daily_limit', 'anthropic', budgets)).toEqual({ kind: 'limit', providerId: 'anthropic', limit: '$2.50', resetsAt: RESETS_AT });
    expect(chatFailureOfCode('ai_daily_limit', 'openai', budgets)).toEqual({ kind: 'limit', providerId: 'openai' });
    expect(chatFailureOfCode('ai_daily_limit', null, budgets)).toEqual({ kind: 'limit', providerId: '' });
    expect(chatFailureOfCode('ai_too_many_calls', 'anthropic', budgets)).toEqual({ kind: 'retry', reason: 'busy' });
    expect(chatFailureOfCode('provider_auth', 'anthropic', budgets)).toEqual({ kind: 'setup' });
    for (const code of ['provider_rate_limit', 'provider_unavailable', 'timeout', 'provider_error'] as const) {
      expect(chatFailureOfCode(code, 'anthropic', budgets), code).toEqual({ kind: 'retry', reason: 'provider' });
    }
    expect(chatFailureOfCode('ai_policy_local_only', null, budgets)).toEqual({ kind: 'policy' });
    expect(chatFailureOfCode('interrupted', null, budgets)).toEqual({ kind: 'retry', reason: 'interrupted' });
    expect(chatFailureOfCode('internal', null, budgets)).toEqual({ kind: 'retry', reason: 'unexpected' });
  });
});

describe('[web-api:chat-web-refusal] the refusal before the stream', () => {
  it('[web-api:chat-web-refusal] each refusal becomes the right outcome, without server text, and context_not_found points to the index', () => {
    expect(chatRefusalOf(apiError({ kind: 'conflict', status: 409, code: 'conflict', reason: 'ai_policy_local_only' }))).toEqual({ outcome: 'failure', failure: { kind: 'policy' } });
    expect(chatRefusalOf(issue('model_not_available', ['model']))).toEqual({ outcome: 'failure', failure: { kind: 'setup' } });
    expect(chatRefusalOf(issue('provider_unavailable', ['provider']))).toEqual({ outcome: 'failure', failure: { kind: 'setup' } });
    expect(chatRefusalOf(issue('answer_in_progress', ['messageId']))).toEqual({ outcome: 'failure', failure: { kind: 'retry', reason: 'busy' } });
    expect(chatRefusalOf(issue('context_not_found', ['context', 2]))).toEqual({ outcome: 'failure', failure: { kind: 'retry', reason: 'unexpected' }, contextIndex: 2 });
    expect(chatRefusalOf(issue('nothing_to_retry', ['answerId']))).toEqual({ outcome: 'reload' });
    expect(chatRefusalOf(apiError({ kind: 'unavailable', status: null }))).toEqual({ outcome: 'failure', failure: { kind: 'retry', reason: 'network' } });
    expect(chatRefusalOf(apiError({ kind: 'unavailable', status: 503 }))).toEqual({ outcome: 'failure', failure: { kind: 'retry', reason: 'network' } });
    expect(chatRefusalOf(apiError({ kind: 'unauthenticated', status: 401 }))).toEqual({ outcome: 'session' });
    const unexpected = { outcome: 'failure', failure: { kind: 'retry', reason: 'unexpected' } };
    expect(chatRefusalOf(apiError({ kind: 'invalid-response', status: 200 }))).toEqual(unexpected);
    expect(chatRefusalOf(apiError({ kind: 'forbidden', status: 403 }))).toEqual(unexpected);
    expect(chatRefusalOf(apiError({ kind: 'not-found', status: 404, resource: 'conversation' }))).toEqual(unexpected);
    expect(chatRefusalOf(apiError({ kind: 'conflict', status: 409, reason: 'ai_daily_limit' }))).toEqual(unexpected);
    expect(chatRefusalOf(issue('message_id_taken', ['messageId']))).toEqual(unexpected);
    expect(chatRefusalOf(issue('context_not_found', ['context']))).toEqual(unexpected);
    expect(chatRefusalOf(new Error('failure'))).toEqual(unexpected);
  });
});
