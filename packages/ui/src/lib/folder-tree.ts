import type { FolderNode, ListNode, SpaceNode } from '#lib/model/hierarchy';

export const FOLDER_TREE_MAX_DEPTH = 4;

export type FolderLevel = 1 | 2 | 3 | 4;

export type ContainerLevel = 0 | FolderLevel;

export interface WalkedFolder {
  folder: FolderNode;
  level: FolderLevel;
  ancestors: FolderNode[];
}

function folderLevel(level: number): FolderLevel {
  if (level <= 1) return 1;
  if (level === 2) return 2;
  if (level === 3) return 3;
  return 4;
}

export function walkFolders(folders: readonly FolderNode[], above: readonly FolderNode[] = []): WalkedFolder[] {
  return folders.flatMap((folder) => [
    { folder, level: folderLevel(above.length + 1), ancestors: [...above] },
    ...walkFolders(folder.folders ?? [], [...above, folder]),
  ]);
}

export function listsOfSpace(space: SpaceNode): ListNode[] {
  return [...space.lists, ...walkFolders(space.folders).flatMap(({ folder }) => folder.lists)];
}

export function spaceHasList(space: SpaceNode, listId: string | null): boolean {
  if (listId === null) return false;
  return listsOfSpace(space).some((list) => list.id === listId);
}

export function childLevel(level: FolderLevel): FolderLevel | null {
  switch (level) {
    case 1:
      return 2;
    case 2:
      return 3;
    case 3:
      return 4;
    case 4:
      return null;
  }
}

export function canCreateSubfolder(level: number): boolean {
  return level < FOLDER_TREE_MAX_DEPTH;
}

export const FOLDER_ROW_INDENT: Readonly<Record<FolderLevel, string>> = { 1: 'pl-4', 2: 'pl-9', 3: 'pl-14', 4: 'pl-19' };

export const ITEM_ROW_INDENT: Readonly<Record<ContainerLevel, string>> = { 0: 'pl-6', 1: 'pl-9', 2: 'pl-14', 3: 'pl-19', 4: 'pl-24' };

export const LIST_DOC_INDENT: Readonly<Record<ContainerLevel, string>> = { 0: 'pl-11', 1: 'pl-14', 2: 'pl-19', 3: 'pl-24', 4: 'pl-29' };

export type PickerDepth = 0 | 1 | 2 | 3 | 4 | 5;

export const PICKER_INDENT: Readonly<Record<PickerDepth, string>> = { 0: '', 1: 'pl-6', 2: 'pl-10', 3: 'pl-14', 4: 'pl-18', 5: 'pl-22' };

export const LIST_PICKER_DEPTH: Readonly<Record<ContainerLevel, PickerDepth>> = { 0: 1, 1: 2, 2: 3, 3: 4, 4: 5 };
