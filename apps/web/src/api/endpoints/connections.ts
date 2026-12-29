import {
  ConnectionSummary,
  ListConnectionsOutput,
  type AgentRootInput,
  type CreateConnectionInput,
  type UpdateConnectionInput,
} from '@physalis/contracts';
import type { ConnectionEdit, NewConnectionInput, SessionTarget } from '@physalis/ui';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';

export async function fetchConnections(client: ApiClient, workspaceId: string, signal?: AbortSignal): Promise<ListConnectionsOutput> {
  return client.read({ path: workspacePath(workspaceId, 'connections'), schema: ListConnectionsOutput, ...withSignal(signal) });
}

export function toApiPlace(target: SessionTarget): AgentRootInput {
  return target.kind === 'workspace' ? { kind: 'workspace' } : { kind: target.kind, id: target.id };
}

export function createConnectionBody(input: NewConnectionInput): CreateConnectionInput {
  return { name: input.name, scopes: [...input.scopes], places: input.places.map(toApiPlace), expiresInDays: input.expiresInDays };
}

export function updateConnectionBody(edit: ConnectionEdit): UpdateConnectionInput {
  return { name: edit.name, scopes: [...edit.scopes], places: edit.places.map(toApiPlace) };
}

export async function updateConnection(client: ApiClient, workspaceId: string, connectionId: string, edit: ConnectionEdit): Promise<ConnectionSummary> {
  return client.write({ method: 'PATCH', path: workspacePath(workspaceId, 'connections', connectionId), body: updateConnectionBody(edit), schema: ConnectionSummary });
}

export async function revokeConnection(client: ApiClient, workspaceId: string, connectionId: string): Promise<ConnectionSummary> {
  return client.write({ method: 'DELETE', path: workspacePath(workspaceId, 'connections', connectionId), schema: ConnectionSummary });
}
