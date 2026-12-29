import { archivedDocKeys } from './archived-docs';
import { queryKeys, keysAffectedByTaskWrite } from './index';

export const trashKeys = {
  all: (workspaceId: string) => [...queryKeys.workspace(workspaceId), 'trash'] as const,
  pages: (workspaceId: string) => [...queryKeys.workspace(workspaceId), 'trash', 'pages'] as const,
};

export function keysAffectedByTrashMove(workspaceId: string): (readonly unknown[])[] {
  return [...keysAffectedByTaskWrite(workspaceId), trashKeys.all(workspaceId)];
}

export function keysAffectedByTrashPurge(workspaceId: string): (readonly unknown[])[] {
  return [trashKeys.all(workspaceId), queryKeys.tasks(workspaceId), queryKeys.searches(workspaceId)];
}

export const TRASH_INVALIDATIONS = {
  delete: keysAffectedByTrashMove,
  restore: keysAffectedByTrashMove,
  purge: keysAffectedByTrashPurge,
} as const;

export function keysAffectedByDocLeave(workspaceId: string): (readonly unknown[])[] {
  return [
    queryKeys.docs(workspaceId),
    queryKeys.hierarchy(workspaceId),
    queryKeys.searches(workspaceId),
    queryKeys.favorites(workspaceId),
    archivedDocKeys.all(workspaceId),
    trashKeys.all(workspaceId),
  ];
}

export function keysAffectedByDocPurge(workspaceId: string): (readonly unknown[])[] {
  return [trashKeys.all(workspaceId), queryKeys.docs(workspaceId), queryKeys.searches(workspaceId)];
}

export const DOC_TRASH_INVALIDATIONS = {
  archive: keysAffectedByDocLeave,
  delete: keysAffectedByDocLeave,
  restoreFromTrash: keysAffectedByDocLeave,
  purge: keysAffectedByDocPurge,
} as const;
