import { MeResponse, type WorkspaceSummary } from '@physalis/contracts';
import type { Actor } from '@physalis/ui';

export function activeWorkspaceOf(me: MeResponse): WorkspaceSummary | null {
  return me.workspaces[0] ?? null;
}

export function currentUserOf(me: MeResponse): Actor {
  const actor = activeWorkspaceOf(me)?.actor ?? null;
  if (actor === null) return { id: me.user.id, name: me.user.email, kind: 'human', isCurrentUser: true };
  return { id: actor.id, name: actor.name, kind: 'human', isCurrentUser: true };
}
