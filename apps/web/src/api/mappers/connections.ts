import type { ConnectionPlace, ConnectionSummary, HierarchyOutput, ListConnectionsOutput } from '@physalis/contracts';
import type { Connection, PathSegment, SessionTargetPath } from '@physalis/ui';

import { toActor } from './actors';
import { pathOfNode } from './hierarchy';

export function toConnectionPlace(place: ConnectionPlace, hierarchy: HierarchyOutput | null): SessionTargetPath {
  if (place.kind === 'workspace') return { target: { kind: 'workspace' }, path: [] };
  const known = hierarchy === null ? null : pathOfNode(hierarchy, place.kind, place.id);
  const name = place.path.at(-1);
  const path: PathSegment[] = known ?? (name === undefined ? [] : [{ id: place.id, name, kind: place.kind }]);
  return { target: { kind: place.kind, id: place.id }, path };
}

export function toConnection(summary: ConnectionSummary, hierarchy: HierarchyOutput | null, selfActorId: string | null): Connection {
  return {
    id: summary.id,
    name: summary.name,
    kind: summary.kind,
    client: summary.client === null ? null : { name: summary.client.name, redirectHost: summary.client.redirectHost },
    createdBy: toActor({ ...summary.createdBy, kind: 'user' }, selfActorId),
    agent: { id: summary.agent.id, name: summary.agent.name, kind: 'agent' },
    scopes: [...summary.scopes],
    places: summary.places.map((place) => toConnectionPlace(place, hierarchy)),
    createdAt: summary.createdAt,
    lastUsedAt: summary.lastUsedAt,
    expiresAt: summary.expiresAt,
    revokedAt: summary.revokedAt,
    openPeriod: summary.openPeriod,
  };
}

export function toConnections(output: ListConnectionsOutput, hierarchy: HierarchyOutput | null, selfActorId: string | null): Connection[] {
  return output.items.map((summary) => toConnection(summary, hierarchy, selfActorId));
}
