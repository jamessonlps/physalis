import './zod-runtime.ts';
import { z } from 'zod';
import { AgentName, CONNECTION_SCOPES, ConnectionPlaces, ConnectionScope, ConnectionScopes, ConnectionSummary } from './agents.ts';
import { IsoDateTime } from './tasks.ts';

export const OAUTH_ACCESS_TOKEN_PREFIX = 'psa_';

export const OAUTH_REFRESH_TOKEN_PREFIX = 'psr_';

export const OAUTH_ACCESS_TOKEN_PATTERN = /^psa_[A-Za-z0-9_-]{43}$/;

export const OAUTH_REFRESH_TOKEN_PATTERN = /^psr_[A-Za-z0-9_-]{43}$/;

export const OauthAccessTokenText = z.string().regex(OAUTH_ACCESS_TOKEN_PATTERN);
export const OauthRefreshTokenText = z.string().regex(OAUTH_REFRESH_TOKEN_PATTERN);

export const OAUTH_ACCESS_TOKEN_SECONDS = 60 * 60;

export const OAUTH_REFRESH_IDLE_DAYS = 90;

export const OAUTH_CODE_SECONDS = 60;

export const OAUTH_REQUEST_MINUTES = 10;

export const OAUTH_UNUSED_CLIENT_HOURS = 24;

export const OAUTH_METADATA_CACHE_MAX_SECONDS = 24 * 60 * 60;

export const OAUTH_SCOPES = CONNECTION_SCOPES;

export function scopesOfParam(param: string | null | undefined): ConnectionScope[] {
  const asked = new Set((param ?? '').split(' ').filter((part) => part !== ''));
  return CONNECTION_SCOPES.filter((scope) => asked.has(scope));
}

export function scopeParamOf(scopes: readonly ConnectionScope[]): string {
  return scopes.join(' ');
}

export const OAUTH_ERROR_CODES = [
  'invalid_request',
  'invalid_client',
  'invalid_grant',
  'unauthorized_client',
  'unsupported_grant_type',
  'unsupported_response_type',
  'invalid_scope',
  'invalid_target',
  'access_denied',
  'invalid_redirect_uri',
  'invalid_client_metadata',
  'temporarily_unavailable',
] as const;
export const OauthErrorCode = z.enum(OAUTH_ERROR_CODES);
export type OauthErrorCode = z.infer<typeof OauthErrorCode>;

export const OauthErrorResponse = z.object({ error: OauthErrorCode, error_description: z.string().optional() });
export type OauthErrorResponse = z.infer<typeof OauthErrorResponse>;

export const OauthRedirectUri = z.string().min(1).max(2000);

export const OauthRegistrationRequest = z.looseObject({
  redirect_uris: z.tuple([OauthRedirectUri], OauthRedirectUri).refine((uris) => uris.length <= 10, { message: 'too_many_redirect_uris' }),
  client_name: z.string().trim().min(1).max(200).optional(),
  token_endpoint_auth_method: z.literal('none').optional(),
  grant_types: z.array(z.enum(['authorization_code', 'refresh_token'])).optional(),
  response_types: z.array(z.literal('code')).optional(),
  scope: z.string().max(1000).optional(),
});
export type OauthRegistrationRequest = z.infer<typeof OauthRegistrationRequest>;

export const OauthRegistrationResponse = z.object({
  client_id: z.string().min(1),
  client_id_issued_at: z.number().int(),
  client_name: z.string(),
  redirect_uris: z.array(z.string()).min(1),
  token_endpoint_auth_method: z.literal('none'),
  grant_types: z.tuple([z.literal('authorization_code'), z.literal('refresh_token')]),
  response_types: z.tuple([z.literal('code')]),
});
export type OauthRegistrationResponse = z.infer<typeof OauthRegistrationResponse>;

export const OauthClientMetadataDocument = z.looseObject({
  client_id: z.string().min(1),
  client_name: z.string().trim().min(1).max(200).optional(),
  redirect_uris: z.array(OauthRedirectUri).min(1).max(10),
  token_endpoint_auth_method: z.literal('none').optional(),
});
export type OauthClientMetadataDocument = z.infer<typeof OauthClientMetadataDocument>;

export const OauthTokenResponse = z.object({
  access_token: OauthAccessTokenText,
  token_type: z.literal('Bearer'),
  expires_in: z.number().int().positive(),
  refresh_token: OauthRefreshTokenText,
  scope: z.string(),
});
export type OauthTokenResponse = z.infer<typeof OauthTokenResponse>;

export const OauthRequestClient = z.object({
  name: z.string(),
  redirectHost: z.string().min(1),
  local: z.boolean(),
});
export type OauthRequestClient = z.infer<typeof OauthRequestClient>;

export const OauthRequestView = z.object({
  id: z.uuid(),
  client: OauthRequestClient,
  requestedScopes: z.array(ConnectionScope),
  expiresAt: IsoDateTime,
});
export type OauthRequestView = z.infer<typeof OauthRequestView>;

export const ApproveOauthRequestInput = z.object({ name: AgentName, scopes: ConnectionScopes, places: ConnectionPlaces });
export type ApproveOauthRequestInput = z.input<typeof ApproveOauthRequestInput>;
export type ParsedApproveOauthRequestInput = z.output<typeof ApproveOauthRequestInput>;

export const ApproveOauthRequestResponse = z.object({ redirectTo: z.url().optional(), connection: ConnectionSummary });
export type ApproveOauthRequestResponse = z.infer<typeof ApproveOauthRequestResponse>;

export const StoredApproveOauthRequestResponse = z.strictObject({ connection: ConnectionSummary });
export type StoredApproveOauthRequestResponse = z.infer<typeof StoredApproveOauthRequestResponse>;

export const DenyOauthRequestResponse = z.object({ redirectTo: z.url().nullable() });
export type DenyOauthRequestResponse = z.infer<typeof DenyOauthRequestResponse>;

export const StoredDenyOauthRequestResponse = z.strictObject({ denied: z.literal(true) });
export type StoredDenyOauthRequestResponse = z.infer<typeof StoredDenyOauthRequestResponse>;

export const AUTHORIZE_SCREEN_ERRORS = ['request_expired', 'invalid_client', 'invalid_request'] as const;
export const AuthorizeScreenError = z.enum(AUTHORIZE_SCREEN_ERRORS);
export type AuthorizeScreenError = z.infer<typeof AuthorizeScreenError>;
