import { FolderId, ListId, RenameStructureInput, SpaceId } from '@physalis/contracts';
import { normalizeStructureName } from './create-structure.ts';
import { parseOrFail } from '../../../shared/domain/index.ts';

export const RENAME_SPACE_OPERATION = 'rename_space';
export const RENAME_FOLDER_OPERATION = 'rename_folder';
export const RENAME_LIST_OPERATION = 'rename_list';

export type NormalizedRenameSpace = { readonly spaceId: SpaceId; readonly name: string };
export type NormalizedRenameFolder = { readonly folderId: FolderId; readonly name: string };
export type NormalizedRenameList = { readonly listId: ListId; readonly name: string };

export function normalizeRenameSpaceInput(spaceId: unknown, value: unknown): NormalizedRenameSpace {
  const id = parseOrFail(SpaceId, spaceId, ['spaceId']);
  return { spaceId: id, name: normalizeStructureName(parseOrFail(RenameStructureInput, value).name) };
}

export function normalizeRenameFolderInput(folderId: unknown, value: unknown): NormalizedRenameFolder {
  const id = parseOrFail(FolderId, folderId, ['folderId']);
  return { folderId: id, name: normalizeStructureName(parseOrFail(RenameStructureInput, value).name) };
}

export function normalizeRenameListInput(listId: unknown, value: unknown): NormalizedRenameList {
  const id = parseOrFail(ListId, listId, ['listId']);
  return { listId: id, name: normalizeStructureName(parseOrFail(RenameStructureInput, value).name) };
}
