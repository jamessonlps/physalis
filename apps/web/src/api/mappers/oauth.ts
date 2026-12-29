import { AuthorizeScreenError, type OauthRequestView } from '@physalis/contracts';
import type { AuthorizeAppError, AuthorizeAppRequest } from '@physalis/ui';

export function toAuthorizeAppRequest(view: OauthRequestView): AuthorizeAppRequest {
  return { client: { name: view.client.name, redirectHost: view.client.redirectHost, local: view.client.local }, requestedScopes: [...view.requestedScopes] };
}

const SCREEN_ERROR: Record<AuthorizeScreenError, AuthorizeAppError> = {
  request_expired: 'request-expired',
  invalid_client: 'invalid-client',
  invalid_request: 'invalid-request',
};

export function toAuthorizeAppError(value: unknown): AuthorizeAppError {
  const parsed = AuthorizeScreenError.safeParse(value);
  return parsed.success ? SCREEN_ERROR[parsed.data] : 'invalid-request';
}

export function authorizeSearchOf(search: Record<string, unknown>): { request?: string; error?: string } {
  const request = typeof search['request'] === 'string' && /^[0-9a-f-]{36}$/i.test(search['request']) ? search['request'] : undefined;
  const error = typeof search['error'] === 'string' ? search['error'] : undefined;
  return { ...(request === undefined ? {} : { request }), ...(error === undefined ? {} : { error }) };
}
