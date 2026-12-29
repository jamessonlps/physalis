import {
  HierarchyOutput,
  CreateSpaceResponse,
  CreateFolderResponse,
  CreateListResponse,
  RenameSpaceResponse,
  RenameFolderResponse,
  RenameListResponse,
  ReorderSpaceResponse,
  MoveFolderResponse,
  MoveListResponse,
  type MoveFolderInput,
  type MoveListInput,
  type ReorderSpaceInput,
  type HierarchyFolder,
  type StatusGroup as ApiStatusGroup,
} from '@physalis/contracts';
import type { StatusGroup } from '@physalis/ui';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';

export async function fetchHierarchy(client: ApiClient, workspaceId: string, signal?: AbortSignal): Promise<HierarchyOutput> {
  return client.read({
    path: workspacePath(workspaceId, 'hierarchy'),
    schema: HierarchyOutput,
    ...withSignal(signal),
  });
}

const API_GROUPS: Record<StatusGroup, ApiStatusGroup> = { 'not-started': 'not_started', active: 'active', closed: 'closed' };

export function toApiStatusGroup(group: StatusGroup): ApiStatusGroup {
  return API_GROUPS[group];
}

export type StructureKind = 'space' | 'folder' | 'list';

export interface StructureInput {
  kind: StructureKind;
  parent: { kind: StructureKind; id: string } | null;
  name: string;
}

export async function createStructure(
  client: ApiClient,
  workspaceId: string,
  hierarchy: HierarchyOutput,
  input: StructureInput,
): Promise<string | null> {
  const { parent, name } = input;
  if (input.kind === 'space') {
    const created = await client.write({ method: 'POST', path: workspacePath(workspaceId, 'spaces'), body: { name }, schema: CreateSpaceResponse });
    return created.id;
  }
  if (input.kind === 'folder') {
    const place = folderPlaceOf(hierarchy, parent);
    if (place === null) return null;
    const created = await client.write({
      method: 'POST',
      path: workspacePath(workspaceId, 'folders'),
      body: { ...place, name },
      schema: CreateFolderResponse,
    });
    return created.id;
  }
  const place = listPlaceOf(hierarchy, parent);
  if (place === null) return null;
  const created = await client.write({
    method: 'POST',
    path: workspacePath(workspaceId, 'lists'),
    body: { ...place, name },
    schema: CreateListResponse,
  });
  return created.id;
}

export async function renameStructure(
  client: ApiClient,
  workspaceId: string,
  input: { kind: StructureKind; id: string; name: string },
): Promise<string> {
  const body = { name: input.name };
  switch (input.kind) {
    case 'space':
      return (await client.write({ method: 'PATCH', path: workspacePath(workspaceId, 'spaces', input.id), body, schema: RenameSpaceResponse })).name;
    case 'folder':
      return (await client.write({ method: 'PATCH', path: workspacePath(workspaceId, 'folders', input.id), body, schema: RenameFolderResponse })).name;
    case 'list':
      return (await client.write({ method: 'PATCH', path: workspacePath(workspaceId, 'lists', input.id), body, schema: RenameListResponse })).name;
  }
}

export async function reorderSpace(client: ApiClient, workspaceId: string, spaceId: string, body: ReorderSpaceInput): Promise<ReorderSpaceResponse> {
  return client.write({ method: 'POST', path: workspacePath(workspaceId, 'spaces', spaceId, 'reorder'), body, schema: ReorderSpaceResponse });
}

export async function moveFolder(client: ApiClient, workspaceId: string, folderId: string, body: MoveFolderInput): Promise<MoveFolderResponse> {
  return client.write({ method: 'POST', path: workspacePath(workspaceId, 'folders', folderId, 'move'), body, schema: MoveFolderResponse });
}

export async function moveList(client: ApiClient, workspaceId: string, listId: string, body: MoveListInput): Promise<MoveListResponse> {
  return client.write({ method: 'POST', path: workspacePath(workspaceId, 'lists', listId, 'move'), body, schema: MoveListResponse });
}

function holdsFolder(folders: readonly HierarchyFolder[], folderId: string): boolean {
  return folders.some((folder) => folder.id === folderId || holdsFolder(folder.folders, folderId));
}

function spaceOfFolder(hierarchy: HierarchyOutput, folderId: string): string | null {
  return hierarchy.spaces.find((space) => holdsFolder(space.folders, folderId))?.id ?? null;
}

function listPlaceOf(hierarchy: HierarchyOutput, parent: StructureInput['parent']): { spaceId: string; folderId: string | null } | null {
  if (parent?.kind === 'space') return { spaceId: parent.id, folderId: null };
  if (parent?.kind !== 'folder') return null;
  const spaceId = spaceOfFolder(hierarchy, parent.id);
  return spaceId === null ? null : { spaceId, folderId: parent.id };
}

function folderPlaceOf(hierarchy: HierarchyOutput, parent: StructureInput['parent']): { spaceId: string; parentFolderId: string | null } | null {
  if (parent?.kind === 'space') return { spaceId: parent.id, parentFolderId: null };
  if (parent?.kind !== 'folder') return null;
  const spaceId = spaceOfFolder(hierarchy, parent.id);
  return spaceId === null ? null : { spaceId, parentFolderId: parent.id };
}
