import type { AuthorizeAppInput } from '@physalis/ui';

import type { ApiClient } from '../core/client';
import { approveOauthRequest, denyOauthRequest } from '../endpoints/oauth';
import { oauthDecisionFailureOf, oauthDecisionFailureText } from '../presenters/oauth';

export type OauthDecisionResult =
  | { kind: 'redirect'; url: string }
  | { kind: 'done'; decision: 'approved' | 'denied' }
  | { kind: 'expired' }
  | { kind: 'failed'; message: string };

function failureOf(error: unknown): OauthDecisionResult {
  const failure = oauthDecisionFailureOf(error);
  return failure === 'expired' ? { kind: 'expired' } : { kind: 'failed', message: oauthDecisionFailureText(failure) };
}

export async function approveOauthAuthorization(client: ApiClient, workspaceId: string, requestId: string, input: AuthorizeAppInput): Promise<OauthDecisionResult> {
  try {
    const response = await approveOauthRequest(client, workspaceId, requestId, input);
    return response.redirectTo === undefined ? { kind: 'done', decision: 'approved' } : { kind: 'redirect', url: response.redirectTo };
  } catch (error) {
    return failureOf(error);
  }
}

export async function denyOauthAuthorization(client: ApiClient, workspaceId: string, requestId: string): Promise<OauthDecisionResult> {
  try {
    const response = await denyOauthRequest(client, workspaceId, requestId);
    return response.redirectTo === null ? { kind: 'done', decision: 'denied' } : { kind: 'redirect', url: response.redirectTo };
  } catch (error) {
    return failureOf(error);
  }
}
