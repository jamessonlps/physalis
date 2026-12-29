import { AgentRoot } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { placesContain, rootContainers, rootFromContainers, WORKSPACE_LEVEL, type TargetChain } from '../../../shared/domain/index.ts';
import { canonicalRoots, type LocatedRoot } from './connection-places.ts';

const PERSONAL = '019a0000-0000-7000-8000-00000000a001';
const JUNIPER = '019a0000-0000-7000-8000-00000000a002';
const FOLDER = '019a0000-0000-7000-8000-00000000a003';
const LIST_IN_FOLDER = '019a0000-0000-7000-8000-00000000a004';
const LIST_IN_JUNIPER = '019a0000-0000-7000-8000-00000000a005';
const CREATED_SPACE = '019a0000-0000-7000-8000-00000000a006';

const at = (root: unknown, chain: TargetChain): LocatedRoot => ({ root: AgentRoot.parse(root), chain });

const workspace: LocatedRoot = { root: { kind: 'workspace' }, chain: WORKSPACE_LEVEL };
const personal = at({ kind: 'space', id: PERSONAL }, { spaceId: PERSONAL, folderIds: [], listId: null });
const juniper = at({ kind: 'space', id: JUNIPER }, { spaceId: JUNIPER, folderIds: [], listId: null });
const folder = at({ kind: 'folder', id: FOLDER }, { spaceId: PERSONAL, folderIds: [FOLDER], listId: null });
const listInFolder = at({ kind: 'list', id: LIST_IN_FOLDER }, { spaceId: PERSONAL, folderIds: [FOLDER], listId: LIST_IN_FOLDER });
const listInJuniper = at({ kind: 'list', id: LIST_IN_JUNIPER }, { spaceId: JUNIPER, folderIds: [], listId: LIST_IN_JUNIPER });

const rootsOf = (...located: LocatedRoot[]) => located.map((entry) => entry.root);

describe('[core:connection-places-rules] the canonical set of the places of a connection', () => {
  it('[core:connection-places-rules] distinct roots stay in the order they came in', () => {
    expect(canonicalRoots([juniper, personal])).toEqual(rootsOf(juniper, personal));
    expect(canonicalRoots([listInJuniper, folder])).toEqual(rootsOf(listInJuniper, folder));
  });

  it('[core:connection-places-rules] a repeated root stays once, at its first position', () => {
    expect(canonicalRoots([personal, juniper, personal])).toEqual(rootsOf(personal, juniper));
    expect(canonicalRoots([workspace, workspace])).toEqual(rootsOf(workspace));
  });

  it('[core:connection-places-rules] a root inside another one leaves without an error, whichever comes first', () => {
    expect(canonicalRoots([listInFolder, personal])).toEqual(rootsOf(personal));
    expect(canonicalRoots([personal, folder, listInFolder, juniper])).toEqual(rootsOf(personal, juniper));
    expect(canonicalRoots([folder, listInFolder, listInJuniper])).toEqual(rootsOf(folder, listInJuniper));
  });

  it('[core:connection-places-rules] the whole workspace absorbs every other root', () => {
    expect(canonicalRoots([personal, listInJuniper, workspace, folder])).toEqual(rootsOf(workspace));
  });

});

describe('[core:connection-places-rules] the reach of a write with several places', () => {
  const inPersonal: TargetChain = { spaceId: PERSONAL, folderIds: [FOLDER], listId: LIST_IN_FOLDER };
  const inJuniper: TargetChain = { spaceId: JUNIPER, folderIds: [], listId: LIST_IN_JUNIPER };
  const inOther: TargetChain = { spaceId: CREATED_SPACE, folderIds: [], listId: null };
  const places = rootsOf(personal, listInJuniper);

  it('[core:connection-places-rules] inside one place or inside another is within reach; inside none is not, even right next to a place', () => {
    expect(placesContain(places, inPersonal)).toBe(true);
    expect(placesContain(places, inJuniper)).toBe(true);
    expect(placesContain(places, { spaceId: JUNIPER, folderIds: [], listId: null })).toBe(false);
    expect(placesContain(places, inOther)).toBe(false);
    expect(placesContain(rootsOf(listInJuniper), inPersonal)).toBe(false);
  });

  it('[core:connection-places-rules] the workspace level (creating a space) is only within the whole workspace', () => {
    expect(placesContain(places, WORKSPACE_LEVEL)).toBe(false);
    expect(placesContain(rootsOf(workspace), WORKSPACE_LEVEL)).toBe(true);
    expect(placesContain(rootsOf(workspace), inOther)).toBe(true);
    expect(placesContain([], inPersonal)).toBe(false);
  });
});

describe('[core:connection-places-rules] the row of a place', () => {
  it('[core:connection-places-rules] each kind of root becomes at most one container column, and the row reads back as the same root', () => {
    const roots = [workspace.root, personal.root, folder.root, listInFolder.root];

    expect(roots.map(rootContainers)).toEqual([
      { spaceId: null, folderId: null, listId: null },
      { spaceId: PERSONAL, folderId: null, listId: null },
      { spaceId: null, folderId: FOLDER, listId: null },
      { spaceId: null, folderId: null, listId: LIST_IN_FOLDER },
    ]);
    expect(roots.map((root) => AgentRoot.parse(rootFromContainers(rootContainers(root))))).toEqual(roots);
  });
});
