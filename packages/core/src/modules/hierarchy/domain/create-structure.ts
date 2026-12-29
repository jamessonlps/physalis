import {
  CreateFolderInput,
  CreateListInput,
  CreateSpaceInput,
  FOLDER_MAX_DEPTH,
  FOLDER_TOO_DEEP,
  NAME_MAX_LENGTH,
  validation,
  type FolderId,
  type SpaceId,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { normalizeText } from '../../../shared/domain/index.ts';

export const CREATE_SPACE_OPERATION = 'create_space';
export const CREATE_FOLDER_OPERATION = 'create_folder';
export const CREATE_LIST_OPERATION = 'create_list';

export type NormalizedCreateSpace = { readonly name: string };
export type NormalizedCreateFolder = { readonly spaceId: SpaceId; readonly parentFolderId: FolderId | null; readonly name: string };
export type NormalizedCreateList = {
  readonly spaceId: SpaceId;
  readonly folderId: FolderId | null;
  readonly name: string;
};

export function normalizeStructureName(name: string): string {
  const issues: ValidationIssue[] = [];
  const normalized = normalizeText(name, ['name'], NAME_MAX_LENGTH, issues);
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return normalized;
}

export function normalizeCreateSpaceInput(value: unknown): NormalizedCreateSpace {
  const parsed = parseOrFail(CreateSpaceInput, value);
  return { name: normalizeStructureName(parsed.name) };
}

export function normalizeCreateFolderInput(value: unknown): NormalizedCreateFolder {
  const parsed = parseOrFail(CreateFolderInput, value);
  return { spaceId: parsed.spaceId, parentFolderId: parsed.parentFolderId ?? null, name: normalizeStructureName(parsed.name) };
}

export function canNestFolder(parentDepth: number): boolean {
  return parentDepth < FOLDER_MAX_DEPTH;
}

export function assertCanNestFolder(parentPath: readonly string[]): void {
  if (!canNestFolder(parentPath.length)) throw new DomainFailure(validation([{ path: ['parentFolderId'], code: FOLDER_TOO_DEEP }]));
}

export function normalizeCreateListInput(value: unknown): NormalizedCreateList {
  const parsed = parseOrFail(CreateListInput, value);
  return { spaceId: parsed.spaceId, folderId: parsed.folderId ?? null, name: normalizeStructureName(parsed.name) };
}
