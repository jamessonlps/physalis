import { describe, expect, it } from 'vitest';
import {
  CreateFolderInput,
  CreateFolderResponse,
  CreateListInput,
  CreateListResponse,
  CreateSpaceInput,
  CreateSpaceResponse,
  DOMAIN_RESOURCES,
  NAME_MAX_LENGTH,
  RenameFolderResponse,
  RenameListResponse,
  RenameSpaceResponse,
  RenameStructureInput,
  StructureName,
} from './index.ts';

const SPACE = '019a0000-0000-7000-8000-000000001010';
const FOLDER = '019a0000-0000-7000-8000-000000001020';

describe('space, folder and list contracts', () => {
  it('the name loses the leading and trailing spaces and cannot be empty or exceed 200 characters', () => {
    expect(StructureName.parse('  Marketing \n')).toBe('Marketing');
    expect(StructureName.safeParse('   ').success).toBe(false);
    expect(StructureName.safeParse('a'.repeat(NAME_MAX_LENGTH)).success).toBe(true);
    expect(StructureName.safeParse('a'.repeat(NAME_MAX_LENGTH + 1)).success).toBe(false);
    expect(NAME_MAX_LENGTH).toBe(200);
  });

  it('CreateSpaceInput requires the name and drops unknown fields', () => {
    expect(CreateSpaceInput.parse({ name: 'Product', trace_id: 'x' })).toEqual({ name: 'Product' });
    expect(CreateSpaceInput.safeParse({}).success).toBe(false);
  });

  it('CreateFolderInput requires a UUID spaceId', () => {
    expect(CreateFolderInput.parse({ spaceId: SPACE, name: 'Q4' })).toEqual({ spaceId: SPACE, name: 'Q4' });
    expect(CreateFolderInput.safeParse({ spaceId: 'x', name: 'Q4' }).success).toBe(false);
    expect(CreateFolderInput.safeParse({ name: 'Q4' }).success).toBe(false);
  });

  it('CreateListInput accepts an absent, null or UUID folderId and refuses any other value', () => {
    expect(CreateListInput.parse({ spaceId: SPACE, name: 'Backlog' })).toEqual({ spaceId: SPACE, name: 'Backlog' });
    expect(CreateListInput.parse({ spaceId: SPACE, folderId: null, name: 'Backlog' }).folderId).toBeNull();
    expect(CreateListInput.parse({ spaceId: SPACE, folderId: FOLDER, name: 'Backlog' }).folderId).toBe(FOLDER);
    expect(CreateListInput.safeParse({ spaceId: SPACE, folderId: 'x', name: 'Backlog' }).success).toBe(false);
  });

  it('the responses are compact: only the id of what was created', () => {
    expect(CreateSpaceResponse.parse({ id: SPACE })).toEqual({ id: SPACE });
    expect(CreateFolderResponse.parse({ id: FOLDER })).toEqual({ id: FOLDER });
    expect(CreateListResponse.parse({ id: SPACE })).toEqual({ id: SPACE });
    expect(CreateSpaceResponse.safeParse({}).success).toBe(false);
  });

  it('space and folder are resources a not_found can point to', () => {
    expect(DOMAIN_RESOURCES).toEqual(expect.arrayContaining(['space', 'folder']));
  });

  it('[api:rename-structure] the rename request only has the name, with the creation rules, and the response carries the renamed node with where it sits', () => {
    expect(RenameStructureInput.parse({ name: '  New name ', spaceId: SPACE })).toEqual({ name: 'New name' });
    expect(RenameStructureInput.safeParse({}).success).toBe(false);
    expect(RenameStructureInput.safeParse({ name: '   ' }).success).toBe(false);
    expect(RenameStructureInput.safeParse({ name: 'a'.repeat(NAME_MAX_LENGTH + 1) }).success).toBe(false);

    expect(RenameSpaceResponse.parse({ id: SPACE, name: 'Product' })).toEqual({ id: SPACE, name: 'Product' });
    expect(RenameFolderResponse.parse({ id: FOLDER, spaceId: SPACE, name: 'Q4' })).toEqual({ id: FOLDER, spaceId: SPACE, name: 'Q4' });
    expect(RenameListResponse.parse({ id: SPACE, spaceId: SPACE, folderId: null, name: 'Backlog' }).folderId).toBeNull();
    expect(RenameListResponse.parse({ id: SPACE, spaceId: SPACE, folderId: FOLDER, name: 'Backlog' }).folderId).toBe(FOLDER);
    expect(RenameListResponse.safeParse({ id: SPACE, spaceId: SPACE, name: 'Backlog' }).success).toBe(false);
    expect(RenameFolderResponse.safeParse({ id: FOLDER, name: 'Q4' }).success).toBe(false);
  });
});
