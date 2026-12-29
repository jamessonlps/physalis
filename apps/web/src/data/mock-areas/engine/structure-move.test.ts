import type { HierarchyMoveRequest } from '@physalis/ui';
import { beforeEach, describe, expect, it } from 'vitest';

import { moveRefusalText } from '../../../api/presenters/structure-move';
import { getAiSettingsState } from '../ai-settings-store';
import { archiveDocIn, deleteDocIn, restoreDocFromTrashIn } from '../doc-trash-sim';
import { hierarchy } from '../selectors/lists';
import { buildAppMutations } from '../structure';
import { createDoc } from './workspace';
import { getState, mutate, resetState } from './store';
import { moveStructureIn } from './structure-move';

const move = (request: Partial<HierarchyMoveRequest> & Pick<HierarchyMoveRequest, 'kind' | 'id'>): HierarchyMoveRequest => ({
  parent: null,
  beforeId: null,
  afterId: null,
  policyChange: null,
  ...request,
});

const space = (id: string) => hierarchy(getState()).find((item) => item.id === id);
const toLocal = { fromLocalOnly: false, toLocalOnly: true };

beforeEach(() => {
  resetState();
});

describe('[web:move-structure-mock] the move in the simulated mode', () => {
  it('[web:move-structure-mock] the seed has a "Local only" space, and its policy comes from the AI settings', () => {
    expect(space('sp-journal')?.folders.map((folder) => [folder.name, folder.lists.map((list) => list.name), folder.docs?.map((doc) => doc.title)])).toEqual([
      ['Health', ['Appointments'], ['Weekly notes']],
    ]);
    expect(getAiSettingsState().localOnly.has('sp-journal')).toBe(true);
  });

  it('[web:move-structure-mock] a list into a folder of another space, at the end, with the toast and the undo that brings it back', async () => {
    const mutations = buildAppMutations();
    const result = await mutations.moveNode(move({ kind: 'list', id: 'ideas', parent: { kind: 'folder', id: 'f-home' }, beforeId: 'routine' }));

    expect(result).toEqual({
      ok: true,
      message: 'List moved to Home',
      description: null,
      undo: move({ kind: 'list', id: 'ideas', parent: { kind: 'space', id: 'sp-physalis' } }),
    });
    expect(space('sp-personal')?.folders.find((folder) => folder.id === 'f-home')?.lists.map((list) => list.id)).toEqual(['renovation', 'routine', 'ideas']);
    expect(getState().lists.find((list) => list.id === 'ideas')?.spaceId).toBe('sp-personal');
    if (!result.ok) throw new Error('the move should pass');
    if (result.undo === null) throw new Error('the move should have an undo');
    expect(await mutations.moveNode(result.undo)).toMatchObject({ ok: true, message: 'List moved to Physalis' });
    expect(space('sp-physalis')?.lists.map((list) => list.id)).toEqual(['ideas']);
  });

  it('[web:move-structure-mock] a folder across spaces takes its subfolders and their lists to the new space; reordering says it only reordered', async () => {
    const mutations = buildAppMutations();
    expect(await mutations.moveNode(move({ kind: 'folder', id: 'f-studies', parent: { kind: 'space', id: 'sp-physalis' }, afterId: 'f-v00' }))).toMatchObject({
      ok: true,
      message: 'Folder moved',
      description: 'Physalis',
    });
    expect(space('sp-physalis')?.folders.map((folder) => folder.id)).toEqual(['f-studies', 'f-v00', 'f-research']);
    expect(getState().folders.filter((folder) => ['f-studies', 'f-distributed'].includes(folder.id)).map((folder) => folder.spaceId)).toEqual(['sp-physalis', 'sp-physalis']);
    expect(getState().lists.filter((list) => ['articles', 'readings'].includes(list.id)).map((list) => list.spaceId)).toEqual(['sp-physalis', 'sp-physalis']);

    expect(await mutations.moveNode(move({ kind: 'folder', id: 'f-research', parent: { kind: 'space', id: 'sp-physalis' }, afterId: 'f-studies' }))).toMatchObject({ ok: true, message: 'Folder reordered', description: null });
    expect(space('sp-physalis')?.folders.map((folder) => folder.id)).toEqual(['f-research', 'f-studies', 'f-v00']);
    expect(await mutations.moveNode(move({ kind: 'space', id: 'sp-journal', afterId: 'sp-physalis' }))).toMatchObject({ ok: true, message: 'Space reordered' });
    expect(getState().spaces.map((item) => item.id)).toEqual(['sp-journal', 'sp-physalis', 'sp-personal']);
  });

  it('[web:move-structure-mock] the same refusals as the API: cycle, height, the policy without confirmation, a neighbor out of place and what does not exist', async () => {
    const mutations = buildAppMutations();
    const refused = (code: Parameters<typeof moveRefusalText>[0]) => ({ ok: false, reason: 'refused', message: moveRefusalText(code) });

    expect(await mutations.moveNode(move({ kind: 'folder', id: 'f-studies', parent: { kind: 'folder', id: 'f-distributed' } }))).toEqual(refused('folder_cycle'));
    expect(await mutations.moveNode(move({ kind: 'folder', id: 'f-studies', parent: { kind: 'folder', id: 'f-studies' } }))).toEqual(refused('folder_cycle'));
    const deep = await mutations.createNode('folder', { kind: 'folder', id: 'f-distributed' }, 'Third');
    if (!deep.ok) throw new Error('the folder should be created');
    expect(await mutations.moveNode(move({ kind: 'folder', id: 'f-v00', parent: { kind: 'folder', id: deep.id } }))).toMatchObject({ ok: true });
    expect(await mutations.moveNode(move({ kind: 'folder', id: 'f-home', parent: { kind: 'folder', id: 'f-v00' } }))).toEqual(refused('folder_too_deep'));
    expect(await mutations.moveNode(move({ kind: 'list', id: 'backend', parent: { kind: 'space', id: 'sp-personal' }, beforeId: 'interface' }))).toEqual(refused('order'));
    expect(await mutations.moveNode(move({ kind: 'space', id: 'sp-personal', beforeId: 'sp-personal' }))).toEqual(refused('order'));
    expect(await mutations.moveNode(move({ kind: 'list', id: 'vanished', parent: { kind: 'space', id: 'sp-personal' } }))).toEqual(refused('not_found'));
    expect(await mutations.moveNode(move({ kind: 'doc', id: 'doc-view' }))).toEqual(refused('not_found'));
    expect(await mutations.moveNode(move({ kind: 'space', id: 'vanished' }))).toEqual(refused('not_found'));
    expect(await mutations.moveNode(move({ kind: 'folder', id: 'f-home', parent: { kind: 'list', id: 'routine' } }))).toEqual(refused('not_found'));
    expect(await mutations.moveNode(move({ kind: 'list', id: 'routine', parent: { kind: 'list', id: 'renovation' } }))).toEqual(refused('not_found'));

    const request = move({ kind: 'list', id: 'routine', parent: { kind: 'space', id: 'sp-journal' } });
    expect(await mutations.moveNode(request)).toEqual({ ok: false, reason: 'reconfirm', request: { ...request, policyChange: toLocal } });
    expect(await mutations.moveNode({ ...request, policyChange: { fromLocalOnly: true, toLocalOnly: false } })).toMatchObject({ ok: false, reason: 'reconfirm' });
    expect(await mutations.moveNode({ ...request, policyChange: toLocal })).toMatchObject({ ok: true, message: 'List moved to Journal' });
  });

  it('[web:move-structure-mock] a doc between docs, into a "Local only" folder with the confirmation, and the undo with the policy the other way round', async () => {
    const mutations = buildAppMutations();
    const research = () => space('sp-physalis')?.folders.find((folder) => folder.id === 'f-research')?.docs?.map((doc) => doc.id);
    expect(research()).toEqual(['doc-meeting', 'doc-search']);
    expect(await mutations.moveNode(move({ kind: 'doc', id: 'doc-search', parent: { kind: 'folder', id: 'f-research' }, afterId: 'doc-meeting' }))).toMatchObject({ ok: true, message: 'Doc reordered' });
    expect(research()).toEqual(['doc-search', 'doc-meeting']);
    expect(await mutations.moveNode(move({ kind: 'doc', id: 'doc-view', parent: { kind: 'folder', id: 'f-research' }, beforeId: 'doc-search', afterId: 'doc-meeting' }))).toMatchObject({ ok: true });
    expect(research()).toEqual(['doc-search', 'doc-view', 'doc-meeting']);

    const result = await mutations.moveNode(move({ kind: 'doc', id: 'doc-meeting', parent: { kind: 'folder', id: 'f-health' }, beforeId: 'doc-notes', policyChange: toLocal }));
    expect(result).toMatchObject({ ok: true, message: 'Doc moved to Health' });
    expect(space('sp-journal')?.folders[0]?.docs?.map((doc) => doc.id)).toEqual(['doc-notes', 'doc-meeting']);
    if (!result.ok || result.undo === null) throw new Error('the move should pass');
    expect(result.undo).toEqual(move({ kind: 'doc', id: 'doc-meeting', parent: { kind: 'folder', id: 'f-research' }, beforeId: 'doc-view', policyChange: { fromLocalOnly: true, toLocalOnly: false } }));
    expect(await mutations.moveNode(result.undo)).toMatchObject({ ok: true });
    expect(research()).toEqual(['doc-search', 'doc-view', 'doc-meeting']);
    expect(await mutations.moveNode(move({ kind: 'doc', id: 'doc-meeting', parent: { kind: 'folder', id: 'f-research' }, afterId: 'doc-search' }))).toMatchObject({ ok: true });
    expect(research()).toEqual(['doc-meeting', 'doc-search', 'doc-view']);
  });

  it('[web:move-structure-mock] a new doc is born at the end of its place, and an archived or deleted doc comes back where it was', () => {
    const id = createDoc({ kind: 'folder', id: 'f-research' });
    const ids = () => space('sp-physalis')?.folders.find((folder) => folder.id === 'f-research')?.docs?.map((doc) => doc.id);
    expect(ids()).toEqual(['doc-meeting', 'doc-search', id]);

    mutate((state) => archiveDocIn(state, 'doc-meeting').state);
    expect(ids()).toEqual(['doc-search', id]);
    mutate((state) => {
      const entry = state.archivedDocs.find((item) => item.doc.id === 'doc-meeting');
      return entry === undefined ? state : { ...state, archivedDocs: state.archivedDocs.filter((item) => item !== entry), docs: [...state.docs, entry.doc] };
    });
    expect(ids()).toEqual(['doc-meeting', 'doc-search', id]);

    mutate((state) => deleteDocIn(state, 'doc-search').state);
    expect(createDoc({ kind: 'folder', id: 'f-research' })).not.toBeNull();
    mutate((state) => restoreDocFromTrashIn(state, 'doc-search').state);
    expect(ids()?.slice(0, 2)).toEqual(['doc-meeting', 'doc-search']);
  });

  it('[web:move-structure-mock] the pure move leaves the state as it is on a refusal', () => {
    const before = getState();
    const outcome = moveStructureIn(before, move({ kind: 'list', id: 'routine', parent: { kind: 'space', id: 'sp-journal' } }), new Set(['sp-journal']));
    expect(outcome).toEqual({ ok: false, code: 'ai_policy_change_unconfirmed', current: toLocal });
    expect(getState()).toBe(before);
  });
});
