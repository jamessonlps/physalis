import { describe, expect, it } from 'vitest';

import type { FolderNode, SpaceNode } from '#lib/domain';

import {
  canCreateSubfolder,
  childLevel,
  FOLDER_ROW_INDENT,
  FOLDER_TREE_MAX_DEPTH,
  ITEM_ROW_INDENT,
  LIST_DOC_INDENT,
  LIST_PICKER_DEPTH,
  listsOfSpace,
  PICKER_INDENT,
  spaceHasList,
  walkFolders,
} from './folder-tree';

const list = (id: string) => ({ id, name: `List ${id}`, openCount: 0 });

const deep: FolderNode = {
  id: 'f1',
  name: 'Projects',
  folders: [
    {
      id: 'f2',
      name: 'Clients',
      folders: [{ id: 'f3', name: 'Active', folders: [{ id: 'f4', name: 'Acme', lists: [list('bottom')] }], lists: [] }],
      lists: [list('middle')],
    },
  ],
  lists: [list('top')],
};
const sibling: FolderNode = { id: 'irma', name: 'Sibling', lists: [] };
const space: SpaceNode = { id: 's', name: 'Work', folders: [deep, sibling], lists: [list('direct')] };

describe('[ui:subfolders-tree] the folder tree rules', () => {
  it('[ui:subfolders-tree] the walk is depth first, in sidebar order, with each level and its ancestors', () => {
    const walked = walkFolders(space.folders);

    expect(walked.map(({ folder, level }) => [folder.id, level])).toEqual([
      ['f1', 1],
      ['f2', 2],
      ['f3', 3],
      ['f4', 4],
      ['irma', 1],
    ]);
    expect(walked[3]?.ancestors.map((folder) => folder.name)).toEqual(['Projects', 'Clients', 'Active']);
    expect(walked[4]?.ancestors).toEqual([]);
  });

  it('[ui:subfolders-tree] the lists of a space come from every level, and a list only at the bottom still belongs to its space', () => {
    expect(listsOfSpace(space).map((item) => item.id)).toEqual(['direct', 'top', 'middle', 'bottom']);
    const onlyAtTheBottom: SpaceNode = { id: 'only', name: 'Only at the bottom', folders: [deep], lists: [] };
    expect(spaceHasList(onlyAtTheBottom, 'bottom')).toBe(true);
    expect(spaceHasList(onlyAtTheBottom, 'direct')).toBe(false);
    expect(spaceHasList(onlyAtTheBottom, null)).toBe(false);
  });

  it('[ui:subfolders-tree] each level has its own indent, one step to the right of the one above', () => {
    expect(Object.values(FOLDER_ROW_INDENT)).toEqual(['pl-4', 'pl-9', 'pl-14', 'pl-19']);
    expect(Object.values(ITEM_ROW_INDENT)).toEqual(['pl-6', 'pl-9', 'pl-14', 'pl-19', 'pl-24']);
    expect(Object.values(LIST_DOC_INDENT)).toEqual(['pl-11', 'pl-14', 'pl-19', 'pl-24', 'pl-29']);
    expect(ITEM_ROW_INDENT[2]).toBe(FOLDER_ROW_INDENT[3]);
    expect(Object.values(LIST_PICKER_DEPTH).map((depth) => PICKER_INDENT[depth])).toEqual(['pl-6', 'pl-10', 'pl-14', 'pl-18', 'pl-22']);
  });

  it('[ui:subfolders-tree] "New folder" only below the last level, and the last level has no child level', () => {
    expect(FOLDER_TREE_MAX_DEPTH).toBe(4);
    expect([1, 2, 3, 4].map(canCreateSubfolder)).toEqual([true, true, true, false]);
    expect(([1, 2, 3, 4] as const).map(childLevel)).toEqual([2, 3, 4, null]);
  });
});
