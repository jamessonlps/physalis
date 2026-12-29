import type { ChatFailure as ApiChatFailure, ChatErrorCode } from '@physalis/contracts';
import { formatUsdMicros, type ChatFailure } from '@physalis/ui';

import { isApiError } from '../core/errors';

export type ChatBudgets = Readonly<Record<string, { limitMicros: number; resetsAt: string }>>;

type ProviderFailureCode = Extract<ApiChatFailure, { kind: 'provider' }>['code'];

function providerFailureOf(code: ProviderFailureCode): ChatFailure {
  return code === 'provider_auth' || code === 'not_configured' ? { kind: 'setup' } : { kind: 'retry', reason: 'provider' };
}

export function chatFailureOfStream(failure: ApiChatFailure): ChatFailure {
  switch (failure.kind) {
    case 'limit':
      return failure.reason === 'ai_daily_limit'
        ? { kind: 'limit', providerId: failure.provider, limit: formatUsdMicros(failure.limitMicros), resetsAt: failure.resetsAt }
        : { kind: 'retry', reason: 'busy' };
    case 'provider':
      return providerFailureOf(failure.code);
    case 'policy':
      return { kind: 'policy' };
    case 'interrupted':
      return { kind: 'retry', reason: 'interrupted' };
    case 'internal':
      return { kind: 'retry', reason: 'unexpected' };
  }
}

export function chatFailureOfCode(code: ChatErrorCode, providerId: string | null, budgets: ChatBudgets): ChatFailure {
  switch (code) {
    case 'ai_daily_limit': {
      if (providerId === null) return { kind: 'limit', providerId: '' };
      const budget = budgets[providerId];
      return budget === undefined ? { kind: 'limit', providerId } : { kind: 'limit', providerId, limit: formatUsdMicros(budget.limitMicros), resetsAt: budget.resetsAt };
    }
    case 'ai_too_many_calls':
      return { kind: 'retry', reason: 'busy' };
    case 'ai_policy_local_only':
      return { kind: 'policy' };
    case 'interrupted':
      return { kind: 'retry', reason: 'interrupted' };
    case 'internal':
      return { kind: 'retry', reason: 'unexpected' };
    case 'provider_auth':
    case 'provider_rate_limit':
    case 'provider_unavailable':
    case 'timeout':
    case 'provider_error':
      return providerFailureOf(code);
  }
}

export type ChatRefusal = { outcome: 'failure'; failure: ChatFailure; contextIndex?: number } | { outcome: 'reload' } | { outcome: 'session' };

export function issueOf(error: unknown, codes: readonly string[]) {
  return isApiError(error) && error.kind === 'validation' ? error.issues.find((issue) => codes.includes(issue.code)) : undefined;
}

export function chatRefusalOf(error: unknown): ChatRefusal {
  if (!isApiError(error)) return { outcome: 'failure', failure: { kind: 'retry', reason: 'unexpected' } };
  if (error.kind === 'unauthenticated') return { outcome: 'session' };
  if (error.kind === 'unavailable') return { outcome: 'failure', failure: { kind: 'retry', reason: 'network' } };
  if (error.kind === 'conflict' && error.reason === 'ai_policy_local_only') return { outcome: 'failure', failure: { kind: 'policy' } };
  if (issueOf(error, ['nothing_to_retry']) !== undefined) return { outcome: 'reload' };
  if (issueOf(error, ['model_not_available', 'provider_unavailable']) !== undefined) return { outcome: 'failure', failure: { kind: 'setup' } };
  if (issueOf(error, ['answer_in_progress']) !== undefined) return { outcome: 'failure', failure: { kind: 'retry', reason: 'busy' } };
  const missing = issueOf(error, ['context_not_found'])?.path[1];
  if (typeof missing === 'number') return { outcome: 'failure', failure: { kind: 'retry', reason: 'unexpected' }, contextIndex: missing };
  return { outcome: 'failure', failure: { kind: 'retry', reason: 'unexpected' } };
}
