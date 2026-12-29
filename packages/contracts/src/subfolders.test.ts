import { describe, expect, it } from 'vitest';
import { CreateFolderToolInput, GetListToolOutput, ListHierarchyToolOutput } from './mcp.ts';
import { HierarchyOutput } from './reads.ts';
import { CreateFolderInput, FOLDER_MAX_DEPTH, FOLDER_OUTSIDE_SPACE, FOLDER_TOO_DEEP } from './structure.ts';

const SPACE = '019a0000-0000-7000-8000-000000000001';
const TOP = '019a0000-0000-7000-8000-000000000011';
const MIDDLE = '019a0000-0000-7000-8000-000000000012';
const LIST = '019a0000-0000-7000-8000-000000000021';
const TRACE_ID = '0af7651916cd43dd8448eb211c80319c';

const folder = (id: string, name: string, folders: unknown[] = []) => ({ id, name, folders, lists: [], docs: [] });

describe('[contracts:subfolders] folders inside folders in the contract', () => {
  it('[contracts:subfolders] the limit and the refusal codes are fixed values', () => {
    expect(FOLDER_MAX_DEPTH).toBe(4);
    expect([FOLDER_TOO_DEEP, FOLDER_OUTSIDE_SPACE]).toEqual(['folder_too_deep', 'folder_outside_space']);
  });

  it('[contracts:subfolders] creating a folder takes an optional parent folder (missing or null is the first level)', () => {
    expect(CreateFolderInput.parse({ spaceId: SPACE, name: 'Clients' })).toEqual({ spaceId: SPACE, name: 'Clients' });
    expect(CreateFolderInput.parse({ spaceId: SPACE, parentFolderId: null, name: 'Clients' }).parentFolderId).toBeNull();
    expect(CreateFolderInput.parse({ spaceId: SPACE, parentFolderId: TOP, name: 'Active' }).parentFolderId).toBe(TOP);
    expect(CreateFolderInput.safeParse({ spaceId: SPACE, parentFolderId: 'folder', name: 'Active' }).success).toBe(false);
    expect(CreateFolderToolInput.parse({ spaceId: SPACE, parentFolderId: TOP, name: 'Active', idempotencyKey: 'key-1' })).toMatchObject({ parentFolderId: TOP });
  });

  it('[contracts:subfolders] the hierarchy nests folders at any depth, and each folder requires its subfolders', () => {
    const deep = folder(TOP, 'Clients', [folder(MIDDLE, 'Active', [folder(LIST, 'Acme', [folder(SPACE, 'Contracts')])])]);
    const parsed = HierarchyOutput.parse({ spaces: [{ id: SPACE, name: 'Work', folders: [deep], lists: [], docs: [] }] });

    expect(parsed.spaces[0]?.folders[0]?.folders[0]?.folders[0]?.folders[0]?.name).toBe('Contracts');
    const withoutSubfolders = { id: MIDDLE, name: 'Active', lists: [], docs: [] };
    expect(HierarchyOutput.safeParse({ spaces: [{ id: SPACE, name: 'Work', folders: [{ ...folder(TOP, 'Clients'), folders: [withoutSubfolders] }], lists: [], docs: [] }] }).success).toBe(false);
  });

  it('[contracts:subfolders] the MCP tree gives each folder its parent, and the list path has every folder level', () => {
    const items = [
      { kind: 'folder', id: TOP, name: 'Clients', spaceId: SPACE, parentFolderId: null },
      { kind: 'folder', id: MIDDLE, name: 'Active', spaceId: SPACE, parentFolderId: TOP },
    ];
    expect(ListHierarchyToolOutput.parse({ places: [{ kind: 'space', id: SPACE, path: ['Work'] }], items, nextCursor: null, trace_id: TRACE_ID }).items).toEqual(items);
    expect(ListHierarchyToolOutput.safeParse({ places: [{ kind: 'workspace', path: [] }], items: [{ kind: 'folder', id: TOP, name: 'Clients', spaceId: SPACE }], nextCursor: null, trace_id: TRACE_ID }).success).toBe(false);

    const output = {
      list: { id: LIST, name: 'Deliveries' },
      path: { space: { id: SPACE, name: 'Work' }, folders: [{ id: TOP, name: 'Clients' }, { id: MIDDLE, name: 'Active' }] },
      statuses: [],
      fields: [],
      trace_id: TRACE_ID,
    };
    expect(GetListToolOutput.parse(output).path.folders.map((item) => item.name)).toEqual(['Clients', 'Active']);
    expect(GetListToolOutput.safeParse({ ...output, path: { space: output.path.space, folder: null } }).success).toBe(false);
  });
});
