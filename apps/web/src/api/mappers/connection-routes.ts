export type ConnectionsTarget =
  | { to: '/settings/connections' }
  | { to: '/settings/connections/$connectionId'; params: { connectionId: string } }
  | { to: '/settings/connections/$connectionId/periods/$periodId'; params: { connectionId: string; periodId: string } };

export function periodRedirect(connectionId: string, periodId: string, ownerId: string | null): ConnectionsTarget | null {
  if (ownerId === connectionId) return null;
  return ownerId === null
    ? { to: '/settings/connections' }
    : { to: '/settings/connections/$connectionId/periods/$periodId', params: { connectionId: ownerId, periodId } };
}
