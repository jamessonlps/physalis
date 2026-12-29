import { m } from '@physalis/i18n';

import { isApiError } from '../core/errors';

export type OauthDecisionFailure = 'expired' | 'invalid' | 'failed';

export function oauthDecisionFailureOf(error: unknown): OauthDecisionFailure {
  if (!isApiError(error)) return 'failed';
  if (error.kind === 'not-found') return 'expired';
  return error.kind === 'validation' ? 'invalid' : 'failed';
}

export function oauthDecisionFailureText(failure: Exclude<OauthDecisionFailure, 'expired'>): string {
  return failure === 'invalid' ? m.auth.authorizeRefused : m.auth.authorizeFailed;
}
