import type { ActorKind, MeResponse } from '@physalis/contracts';
import type { Actor } from '@physalis/ui';

import { UNKNOWN_ACTOR_NAME } from '../presenters/activity';

export function toActor(actor: { id: string; kind: ActorKind; name: string }, selfActorId: string | null): Actor {
  return {
    id: actor.id,
    name: actor.name,
    kind: actor.kind === 'agent' ? 'agent' : 'human',
    ...(actor.id === selfActorId ? { isCurrentUser: true } : {}),
  };
}

export function unknownActor(id: string): Actor {
  return { id, name: UNKNOWN_ACTOR_NAME, kind: 'human' };
}

export interface ActorDirectory {
  all: Actor[];
  get: (id: string) => Actor;
}

export function actorDirectory(items: readonly { id: string; kind: ActorKind; name: string }[], selfActorId: string | null): ActorDirectory {
  const all = items.map((item) => toActor(item, selfActorId));
  const byId = new Map(all.map((actor) => [actor.id, actor]));
  return { all, get: (id) => byId.get(id) ?? unknownActor(id) };
}

export function selfActorIdOf(me: MeResponse): string | null {
  return me.workspaces[0]?.actor?.id ?? null;
}
