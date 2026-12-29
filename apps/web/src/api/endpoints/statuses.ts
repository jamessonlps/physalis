import {
  ListStatusesOutput,
  CreateStatusResponse,
  UpdateStatusResponse,
  ReorderStatusResponse,
  DeleteStatusResponse,
  ReplaceStatusesResponse,
  type ListStatusUsage,
  type CategoryColor,
  type StatusGroup,
  type ListStatus,
} from '@physalis/contracts';
import type { ListStatusItem } from '@physalis/ui';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';
import { toApiStatusGroup } from './hierarchy';

export async function fetchListStatuses(client: ApiClient, workspaceId: string, listId: string, signal?: AbortSignal): Promise<ListStatusUsage[]> {
  const output = await client.read({ path: workspacePath(workspaceId, 'lists', listId, 'statuses'), schema: ListStatusesOutput, ...withSignal(signal) });
  return output.items;
}

export async function createListStatus(
  client: ApiClient,
  workspaceId: string,
  listId: string,
  input: { name: string; color: CategoryColor; group: StatusGroup },
): Promise<ListStatus> {
  return client.write({
    method: 'POST',
    path: workspacePath(workspaceId, 'lists', listId, 'statuses'),
    body: { name: input.name, color: input.color, group: input.group },
    schema: CreateStatusResponse,
  });
}

export async function updateListStatus(
  client: ApiClient,
  workspaceId: string,
  listId: string,
  statusId: string,
  changes: { name?: string; color?: CategoryColor; group?: StatusGroup },
): Promise<ListStatus> {
  return client.write({
    method: 'PATCH',
    path: workspacePath(workspaceId, 'lists', listId, 'statuses', statusId),
    body: {
      ...(changes.name === undefined ? {} : { name: changes.name }),
      ...(changes.color === undefined ? {} : { color: changes.color }),
      ...(changes.group === undefined ? {} : { group: changes.group }),
    },
    schema: UpdateStatusResponse,
  });
}

export async function reorderListStatus(
  client: ApiClient,
  workspaceId: string,
  listId: string,
  statusId: string,
  neighbors: { beforeStatusId: string | null; afterStatusId: string | null },
): Promise<ListStatus> {
  return client.write({
    method: 'POST',
    path: workspacePath(workspaceId, 'lists', listId, 'statuses', statusId, 'reorder'),
    body: { beforeStatusId: neighbors.beforeStatusId, afterStatusId: neighbors.afterStatusId },
    schema: ReorderStatusResponse,
  });
}

export async function deleteListStatus(
  client: ApiClient,
  workspaceId: string,
  listId: string,
  statusId: string,
  targetStatusId: string | null,
): Promise<DeleteStatusResponse> {
  const path = workspacePath(workspaceId, 'lists', listId, 'statuses', statusId);
  return client.write({
    method: 'DELETE',
    path: targetStatusId === null ? path : `${path}?${new URLSearchParams({ targetStatusId }).toString()}`,
    schema: DeleteStatusResponse,
  });
}

export type StatusSourceInput = { kind: 'template'; templateId: string } | { kind: 'list'; listId: string };

export async function replaceListStatuses(client: ApiClient, workspaceId: string, listId: string, source: StatusSourceInput): Promise<ReplaceStatusesResponse> {
  return client.write({
    method: 'PUT',
    path: workspacePath(workspaceId, 'lists', listId, 'statuses'),
    body: { source },
    schema: ReplaceStatusesResponse,
  });
}

export function toApiStatusChanges(changes: { name?: string; color?: CategoryColor; group?: ListStatusItem['group'] }): { name?: string; color?: CategoryColor; group?: StatusGroup } {
  return {
    ...(changes.name === undefined ? {} : { name: changes.name }),
    ...(changes.color === undefined ? {} : { color: changes.color }),
    ...(changes.group === undefined ? {} : { group: toApiStatusGroup(changes.group) }),
  };
}
