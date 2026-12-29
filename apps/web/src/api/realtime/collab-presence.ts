import type { MeResponse } from '@physalis/contracts';
import { m } from '@physalis/i18n';
import { compareNames, type DocPeer } from '@physalis/ui';

import { activeWorkspaceOf } from '../mappers/session';

export const PRESENCE_FIELD = 'user';

export const PRESENCE_NAME_MAX = 80;

export const PRESENCE_ID_MAX = 80;

export interface PresenceIdentity {
  id: string;
  name: string;
}

export interface AwarenessState {
  clientId: number;
  [field: string]: unknown;
}

const CONTROL = /\p{Cc}/u;

export function presenceIdentityOf(value: unknown): PresenceIdentity | null {
  if (typeof value !== 'object' || value === null || !('id' in value) || !('name' in value)) return null;
  const { id, name } = value;
  if (typeof id !== 'string' || typeof name !== 'string') return null;
  const trimmed = name.trim();
  if (id === '' || id.length > PRESENCE_ID_MAX || CONTROL.test(id)) return null;
  if (trimmed === '' || trimmed.length > PRESENCE_NAME_MAX || CONTROL.test(trimmed)) return null;
  return { id, name: trimmed };
}

export const PRESENCE_UNNAMED = m.docs.unnamed;

export function publishedIdentity(me: MeResponse): PresenceIdentity | null {
  const actor = activeWorkspaceOf(me)?.actor ?? null;
  if (actor === null) return presenceIdentityOf({ id: me.user.id, name: PRESENCE_UNNAMED });
  return presenceIdentityOf({ id: actor.id, name: actor.name });
}


export function peersFromAwareness(states: readonly AwarenessState[], ownClientId: number, selfId: string | null): DocPeer[] {
  const byId = new Map<string, DocPeer>();
  for (const state of states) {
    if (state.clientId === ownClientId) continue;
    const identity = presenceIdentityOf(state[PRESENCE_FIELD]);
    if (identity === null || byId.has(identity.id)) continue;
    byId.set(identity.id, { id: identity.id, name: identity.name, self: identity.id === selfId });
  }
  return [...byId.values()].sort((a, b) => compareNames(a.name, b.name) || (a.id < b.id ? -1 : 1));
}

export function samePeers(a: readonly DocPeer[], b: readonly DocPeer[]): boolean {
  return a.length === b.length && a.every((peer, index) => {
    const other = b[index];
    return other !== undefined && other.id === peer.id && other.name === peer.name && other.self === peer.self;
  });
}
