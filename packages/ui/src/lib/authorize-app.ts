import { m } from '@physalis/i18n';

import { accessOf, type ConnectionAccess } from '#lib/connection-summary';
import { CONNECTION_SCOPES, type AuthorizeAppClient, type AuthorizeAppError, type ConnectionScope } from '#lib/model/agents';

export function authorizeTitle(client: AuthorizeAppClient): string {
  return m.auth.authorizeTitle({ name: client.name });
}

export const AUTHORIZE_DESCRIPTION = m.auth.authorizeDescription;

export function authorizeDestination(client: AuthorizeAppClient): string {
  return client.local ? m.auth.authorizeDestinationLocal({ host: client.redirectHost }) : m.auth.authorizeDestinationRemote({ host: client.redirectHost });
}

export const REMOTE_APP_NOTE = m.auth.remoteAppNote;

export const LOCAL_APP_NOTE = m.auth.localAppNote;

export function authorizeAccessDefault(requested: readonly ConnectionScope[]): { access: ConnectionAccess; custom: ConnectionScope[] } {
  const scopes = CONNECTION_SCOPES.filter((scope) => requested.includes(scope));
  return { access: accessOf(scopes), custom: scopes.length === 0 ? ['tasks:write'] : scopes };
}

export function authorizeDefaultName(client: AuthorizeAppClient): string {
  return client.name.slice(0, 60);
}

export const AUTHORIZE_ERROR_TEXT: Record<AuthorizeAppError, { title: string; description: string }> = {
  'request-expired': { title: m.auth.requestExpiredTitle, description: m.auth.requestExpiredDescription },
  'invalid-client': { title: m.auth.invalidClientTitle, description: m.auth.invalidClientDescription },
  'invalid-request': { title: m.auth.invalidRequestTitle, description: m.auth.invalidRequestDescription },
};

export function authorizeDoneText(decision: 'approved' | 'denied'): { title: string; description: string } {
  return decision === 'approved'
    ? { title: m.auth.approvedTitle, description: m.auth.approvedDescription }
    : { title: m.auth.deniedTitle, description: m.auth.deniedDescription };
}
