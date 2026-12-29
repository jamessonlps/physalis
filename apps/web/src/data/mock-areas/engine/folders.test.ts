import { FOLDER_MAX_DEPTH } from '@physalis/contracts';
import { beforeEach, describe, expect, it } from 'vitest';

import { buildAppMutations } from '../structure';
import { locationPath, pathOf } from '../selectors/base';
import { hierarchy, workIndex } from '../selectors/lists';
import { targetPath } from '../selectors/sessions';
import { canNestFolder, childFolders, folderPath } from './folders';
import { createNode, getState, resetState } from './store';

beforeEach(() => {
  resetState();
});

function folderUnder(parent: { kind: 'space' | 'folder'; id: string }, name: string): string {
  const id = createNode('folder', parent, name);
  if (id === null) throw new Error(`the folder ${name} was rejected`);
  return id;
}

describe('[web:subfolders-mock] subfolders in the simulated mode', () => {
  it('[web:subfolders-mock] creates a folder inside a folder down to the limit and refuses the fifth level, like the API', async () => {
    const first = folderUnder({ kind: 'space', id: 'sp-physalis' }, 'Clients');
    const second = folderUnder({ kind: 'folder', id: first }, 'Active');
    const third = folderUnder({ kind: 'folder', id: second }, 'Acme');
    const fourth = folderUnder({ kind: 'folder', id: third }, 'Contracts');

    expect(folderPath(getState().folders, fourth).map((folder) => folder.name)).toEqual(['Clients', 'Active', 'Acme', 'Contracts']);
    expect(folderPath(getState().folders, fourth)).toHaveLength(FOLDER_MAX_DEPTH);
    expect(getState().folders.find((folder) => folder.id === fourth)).toMatchObject({ spaceId: 'sp-physalis', parentFolderId: third });
    expect(canNestFolder(getState().folders, third)).toBe(true);
    expect(canNestFolder(getState().folders, fourth)).toBe(false);

    const before = getState().folders.length;
    expect(createNode('folder', { kind: 'folder', id: fourth }, 'Fifth level')).toBeNull();
    expect(createNode('folder', { kind: 'folder', id: 'folder-that-does-not-exist' }, 'X')).toBeNull();
    expect(getState().folders).toHaveLength(before);
    const mutations = buildAppMutations();
    expect(await mutations.createNode('folder', { kind: 'folder', id: fourth }, 'Fifth level')).toEqual({ ok: false, reason: 'failed', traceId: null });
    expect(await mutations.createNode('folder', { kind: 'folder', id: 'folder-that-does-not-exist' }, 'X')).toEqual({ ok: false, reason: 'not-found' });
  });

  it('[web:subfolders-mock] the tree, the paths and the order of the lists go through every level', () => {
    const first = folderUnder({ kind: 'space', id: 'sp-physalis' }, 'Clients');
    const second = folderUnder({ kind: 'folder', id: first }, 'Active');
    const deep = createNode('list', { kind: 'folder', id: second }, 'Deliveries');
    const top = createNode('list', { kind: 'folder', id: first }, 'Prospecting');
    if (deep === null || top === null) throw new Error('list rejected');
    const state = getState();

    const space = hierarchy(state).find((item) => item.id === 'sp-physalis');
    const clients = space?.folders.find((folder) => folder.id === first);
    expect(clients?.folders?.map((folder) => folder.name)).toEqual(['Active']);
    expect(clients?.folders?.[0]?.lists.map((list) => list.name)).toEqual(['Deliveries']);
    expect(clients?.lists.map((list) => list.name)).toEqual(['Prospecting']);
    expect(space?.folders.find((folder) => folder.id === 'f-v00')).not.toHaveProperty('folders');

    expect(pathOf(state, deep).map((segment) => segment.name)).toEqual(['Physalis', 'Clients', 'Active', 'Deliveries']);
    expect(locationPath(state, { kind: 'folder', id: second }).map((segment) => segment.name)).toEqual(['Physalis', 'Clients', 'Active']);
    expect(targetPath(state, { kind: 'folder', id: second }).map((segment) => segment.kind)).toEqual(['space', 'folder', 'folder']);
    const order = [...workIndex(state).keys()];
    expect(order.indexOf(deep)).toBeLessThan(order.indexOf(top));
    expect(childFolders(state.folders, 'sp-physalis', first).map((folder) => folder.id)).toEqual([second]);
  });

  it('[web:subfolders-mock] the seed has a subfolder with a list and a doc', () => {
    const state = getState();
    const personal = hierarchy(state).find((item) => item.id === 'sp-personal');
    const studies = personal?.folders.find((folder) => folder.id === 'f-studies');

    expect(studies?.folders?.map((folder) => [folder.name, folder.lists.map((list) => list.name), folder.docs?.map((doc) => doc.title)])).toEqual([
      ['Distributed systems', ['Articles'], ['Reading the Raft paper']],
    ]);
    expect(pathOf(state, 'articles').map((segment) => segment.name)).toEqual(['Personal', 'Studies', 'Distributed systems', 'Articles']);
  });
});
