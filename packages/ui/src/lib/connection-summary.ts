import { m } from '@physalis/i18n';

import { CONNECTION_SCOPE_LABEL, CONNECTION_SCOPES, type Connection, type ConnectionScope, type SessionTargetPath } from '#lib/domain';
import { formatInstantDate, formatList } from '#lib/format';

export type ConnectionAccess = 'read-only' | 'read-write' | 'custom';

export function isReadWrite(scopes: readonly ConnectionScope[]): boolean {
  return CONNECTION_SCOPES.every((scope) => scopes.includes(scope));
}

export function accessOf(scopes: readonly ConnectionScope[]): ConnectionAccess {
  if (scopes.length === 0) return 'read-only';
  return isReadWrite(scopes) ? 'read-write' : 'custom';
}

export function permissionsSummary(scopes: readonly ConnectionScope[]): string {
  const access = accessOf(scopes);
  if (access === 'read-only') return m.connections.accessReadOnly;
  if (access === 'read-write') return m.connections.accessReadWrite;
  return formatList(CONNECTION_SCOPES.filter((scope) => scopes.includes(scope)).map((scope) => CONNECTION_SCOPE_LABEL[scope]));
}

function placeName({ path }: SessionTargetPath): string {
  return path.at(-1)?.name ?? m.connections.placeGone;
}

export function placesSummary(places: readonly SessionTargetPath[]): string {
  if (places.some((place) => place.target.kind === 'workspace')) return m.connections.wholeWorkspace;
  if (places.length <= 2) return formatList(places.map(placeName));
  return m.connections.placesMore({ names: places.slice(0, 2).map(placeName).join(', '), count: places.length - 2 });
}

export const CONNECTION_VALIDITY: readonly { days: 30 | 90 | 365 | null; label: string }[] = [
  { days: 30, label: m.connections.days30 },
  { days: 90, label: m.connections.days90 },
  { days: 365, label: m.connections.year1 },
  { days: null, label: m.connections.noExpiration },
];

export const CONNECTION_VALIDITY_DEFAULT = 90 as const;

export type ConnectionState = 'active' | 'expired' | 'revoked';

export function connectionState(connection: Pick<Connection, 'expiresAt' | 'revokedAt'>, now: string): ConnectionState {
  if (connection.revokedAt !== null) return 'revoked';
  return connection.expiresAt !== null && connection.expiresAt < now ? 'expired' : 'active';
}

export function validityText(connection: Pick<Connection, 'expiresAt' | 'revokedAt'>, now: string): string {
  const state = connectionState(connection, now);
  if (state === 'revoked' && connection.revokedAt !== null) return m.connections.revokedOn({ date: formatInstantDate(connection.revokedAt) });
  if (connection.expiresAt === null) return m.connections.noExpiration;
  const date = formatInstantDate(connection.expiresAt);
  return state === 'expired' ? m.connections.expiredOn({ date }) : m.connections.expiresOn({ date });
}

export const CONNECTION_KIND_LABEL: Record<Connection['kind'], string> = { token: m.connections.kindToken, oauth: m.connections.kindApp };

export function createdConnectionNote(scopes: readonly ConnectionScope[]): string {
  if (accessOf(scopes) === 'read-only') return m.connections.createdNoteReadOnly;
  return m.connections.createdNoteWrite;
}
