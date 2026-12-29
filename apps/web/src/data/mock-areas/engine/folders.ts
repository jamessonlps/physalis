import { FOLDER_MAX_DEPTH } from '@physalis/contracts';

import type { FolderRecord } from './types';

export function folderPath(folders: readonly FolderRecord[], folderId: string | null): FolderRecord[] {
  const path: FolderRecord[] = [];
  let current = folderId === null ? undefined : folders.find((item) => item.id === folderId);
  while (current !== undefined && path.length < FOLDER_MAX_DEPTH) {
    path.unshift(current);
    const parentId = current.parentFolderId;
    current = parentId === null ? undefined : folders.find((item) => item.id === parentId);
  }
  return path;
}

export function canNestFolder(folders: readonly FolderRecord[], parentId: string): boolean {
  const path = folderPath(folders, parentId);
  return path.length > 0 && path.length < FOLDER_MAX_DEPTH;
}

export function childFolders(folders: readonly FolderRecord[], spaceId: string, parentId: string | null): FolderRecord[] {
  return folders.filter((item) => item.spaceId === spaceId && item.parentFolderId === parentId);
}
