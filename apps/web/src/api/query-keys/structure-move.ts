import { archivedKeys } from './archive';
import { archivedDocKeys } from './archived-docs';
import { queryKeys } from './index';
import { trashKeys } from './trash';

export function keysAffectedBySpaceReorder(workspaceId: string): (readonly unknown[])[] {
  return [queryKeys.hierarchy(workspaceId), queryKeys.aiPolicies(workspaceId)];
}

export function keysAffectedByContainerMove(workspaceId: string): (readonly unknown[])[] {
  return [queryKeys.hierarchy(workspaceId), trashKeys.all(workspaceId), archivedKeys.all(workspaceId), archivedDocKeys.all(workspaceId)];
}

export function keysAffectedByDocMove(workspaceId: string): (readonly unknown[])[] {
  return [queryKeys.hierarchy(workspaceId), queryKeys.docs(workspaceId), queryKeys.searches(workspaceId)];
}

export const STRUCTURE_MOVE_INVALIDATIONS = {
  space: keysAffectedBySpaceReorder,
  folder: keysAffectedByContainerMove,
  list: keysAffectedByContainerMove,
  doc: keysAffectedByDocMove,
} as const;
