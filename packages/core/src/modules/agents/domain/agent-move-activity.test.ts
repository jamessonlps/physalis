import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { requestHash } from '../../../shared/domain/index.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { normalizeAgentMoveDocInput, normalizeMoveDocInput } from '../../docs/domain/doc-move.ts';
import { placeNamePath, type PlaceNames } from '../../hierarchy/domain/list-path.ts';
import {
  agentMoveHash,
  moveActivity,
  neighborsAtPosition,
  normalizeAgentMoveFolderInput,
  normalizeAgentMoveListInput,
  normalizeAgentReorderSpaceInput,
  normalizeMoveFolderInput,
  normalizeMoveListInput,
  normalizeReorderSpaceInput,
  sitsInGapOf,
} from '../../hierarchy/domain/move-structure.ts';
import { isSessionMove, SESSION_MOVE_OPERATIONS, writeTargetRef } from './session-writes.ts';

const SPACE = '019a0000-0000-7000-8000-000000003800';
const OTHER_SPACE = '019a0000-0000-7000-8000-000000003801';
const FOLDER = '019a0000-0000-7000-8000-000000003802';
const SUB = '019a0000-0000-7000-8000-000000003803';
const LIST = '019a0000-0000-7000-8000-000000003804';
const DOC = '019a0000-0000-7000-8000-000000003805';
const NEIGHBOR = '019a0000-0000-7000-8000-000000003806';
const POLICY = { from: 'allowed', to: 'local_only' } as const;

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have thrown');
}

describe('[core:agent-move-activity] the activity, the target and the request of the agent moves', () => {
  it('[core:agent-move-activity] one builder of the activity for the person, the agent and the undo: the container with no item and its id in after, the doc with its item, no revision, never archivedAt', () => {
    const before = { id: FOLDER, spaceId: SPACE, parentFolderId: null, position: 'a0' };
    const after = { id: FOLDER, spaceId: OTHER_SPACE, parentFolderId: SUB, position: 'a1' };
    expect(moveActivity('move_folder', null, { before, after })).toEqual({ operation: 'move_folder', itemId: null, before, after, revision: null });
    const doc = { id: DOC, ref: 'DOC-3', location: { kind: 'list', id: LIST }, spaceId: SPACE, position: 'a0' };
    expect(moveActivity('undo_session', DOC, { before: doc, after: { ...doc, archivedAt: '2026-11-30T12:00:00.000Z' } })).toEqual({
      operation: 'undo_session',
      itemId: DOC,
      before: doc,
      after: doc,
      revision: null,
    });
    expect(moveActivity('reorder_space', null, { before: { id: SPACE, position: 'a0' }, after: { id: SPACE, position: 'a1' } }).after).toEqual({ id: SPACE, position: 'a1' });
  });

  it('[core:agent-move-activity] the four moves have a target: the structure by after.id, the doc by the item', () => {
    expect(writeTargetRef('reorder_space', null, { id: SPACE, position: 'a1' })).toEqual({ kind: 'space', id: SPACE });
    expect(writeTargetRef('move_folder', null, { id: FOLDER, spaceId: SPACE, parentFolderId: null, position: 'a1' })).toEqual({ kind: 'folder', id: FOLDER });
    expect(writeTargetRef('move_list', null, { id: LIST, spaceId: SPACE, folderId: FOLDER, position: 'a1' })).toEqual({ kind: 'list', id: LIST });
    expect(writeTargetRef('move_doc', DOC, { id: DOC })).toEqual({ kind: 'doc', id: DOC });
    expect(() => writeTargetRef('move_doc', null, null)).toThrow(ZodError);
    expect(() => writeTargetRef('move_list', null, { position: 'a1' })).toThrow(ZodError);
    expect(SESSION_MOVE_OPERATIONS).toEqual(['move_folder', 'move_list', 'move_doc', 'reorder_space']);
    for (const operation of SESSION_MOVE_OPERATIONS) expect(isSessionMove(operation)).toBe(true);
    expect(isSessionMove('rename_folder')).toBe(false);
  });

  it('[core:agent-move-activity] the agent request: an absent neighbor and a null one hash the same, the policy change is null and out of the hash, and it is the person normalized request', () => {
    const folder = normalizeAgentMoveFolderInput(FOLDER, { spaceId: SPACE, parentFolderId: SUB });
    expect(folder).toEqual(normalizeMoveFolderInput(FOLDER, { spaceId: SPACE, parentFolderId: SUB, beforeFolderId: null, afterFolderId: null }));
    expect(folder.aiPolicyChange).toBeNull();
    expect(normalizeAgentMoveFolderInput(FOLDER, { spaceId: SPACE, parentFolderId: SUB, aiPolicyChange: POLICY }).aiPolicyChange).toBeNull();
    const absent = requestHash('move_folder', agentMoveHash(folder));
    expect(requestHash('move_folder', agentMoveHash(normalizeAgentMoveFolderInput(FOLDER, { spaceId: SPACE, parentFolderId: SUB, beforeFolderId: null, afterFolderId: null })))).toBe(absent);
    expect(requestHash('move_folder', agentMoveHash(normalizeAgentMoveFolderInput(FOLDER, { spaceId: SPACE, parentFolderId: SUB, afterFolderId: NEIGHBOR })))).not.toBe(absent);
    expect(agentMoveHash(folder)).not.toHaveProperty('aiPolicyChange');
    expect(agentMoveHash(folder)).toEqual({ folderId: FOLDER, spaceId: SPACE, parentFolderId: SUB, beforeFolderId: null, afterFolderId: null });

    expect(normalizeAgentMoveListInput(LIST, { spaceId: SPACE, folderId: null, afterListId: NEIGHBOR })).toEqual(
      normalizeMoveListInput(LIST, { spaceId: SPACE, folderId: null, beforeListId: null, afterListId: NEIGHBOR }),
    );
    expect(normalizeAgentReorderSpaceInput(SPACE, {})).toEqual(normalizeReorderSpaceInput(SPACE, { beforeSpaceId: null, afterSpaceId: null }));
    expect(normalizeAgentMoveDocInput('doc-3', { location: { kind: 'folder', id: FOLDER } })).toEqual(
      normalizeMoveDocInput('doc-3', { location: { kind: 'folder', id: FOLDER }, beforeDocId: null, afterDocId: null }),
    );
    expect(normalizeAgentMoveDocInput(DOC, { location: { kind: 'list', id: LIST }, aiPolicyChange: POLICY }).aiPolicyChange).toBeNull();

    expect(failureOf(() => normalizeAgentMoveFolderInput('folder', { spaceId: SPACE, parentFolderId: null }))).toMatchObject({ kind: 'validation', issues: [{ path: ['folderId'] }] });
    expect(failureOf(() => normalizeAgentMoveListInput('list', { spaceId: SPACE, folderId: null }))).toMatchObject({ kind: 'validation', issues: [{ path: ['listId'] }] });
    expect(failureOf(() => normalizeAgentReorderSpaceInput('space', {}))).toMatchObject({ kind: 'validation', issues: [{ path: ['spaceId'] }] });
    expect(failureOf(() => normalizeAgentMoveDocInput('note', { location: { kind: 'list', id: LIST } }))).toMatchObject({ kind: 'validation' });
    expect(failureOf(() => normalizeAgentMoveListInput(LIST, { spaceId: SPACE }))).toMatchObject({ kind: 'validation' });
  });

  it('[core:agent-move-activity] the path of names of a place, pure: the space, the folders from the top and the list, with the current names; the unknown names are left out', () => {
    const names: PlaceNames = {
      spaces: new Map([[SPACE, 'Home']]),
      folders: new Map([
        [FOLDER, { name: 'Construction', spaceId: SPACE, pathIds: [FOLDER] }],
        [SUB, { name: 'Bathroom', spaceId: SPACE, pathIds: [FOLDER, SUB] }],
      ]),
      lists: new Map([
        [LIST, { name: 'Shopping', spaceId: SPACE, folderId: SUB }],
        [NEIGHBOR, { name: 'Loose', spaceId: SPACE, folderId: null }],
      ]),
    };
    expect(placeNamePath({ kind: 'space', id: SPACE }, names)).toEqual(['Home']);
    expect(placeNamePath({ kind: 'folder', id: SUB }, names)).toEqual(['Home', 'Construction', 'Bathroom']);
    expect(placeNamePath({ kind: 'list', id: LIST }, names)).toEqual(['Home', 'Construction', 'Bathroom', 'Shopping']);
    expect(placeNamePath({ kind: 'list', id: NEIGHBOR }, names)).toEqual(['Home', 'Loose']);
    expect(placeNamePath({ kind: 'space', id: OTHER_SPACE }, names)).toEqual([]);
    expect(placeNamePath({ kind: 'folder', id: OTHER_SPACE }, names)).toEqual([]);
    expect(placeNamePath({ kind: 'list', id: OTHER_SPACE }, names)).toEqual([]);
    const missingFolder: PlaceNames = { ...names, lists: new Map([[LIST, { name: 'Shopping', spaceId: SPACE, folderId: OTHER_SPACE }]]) };
    expect(placeNamePath({ kind: 'list', id: LIST }, missingFolder)).toEqual(['Home', 'Shopping']);
  });

  it('[core:agent-move-activity] the gap of an old position among the siblings of now, without the node; the node already sits in it or not', () => {
    const siblings = [
      { id: 'b', position: 'a1' },
      { id: 'a', position: 'a0' },
      { id: 'n', position: 'a5' },
      { id: 'c', position: 'a2' },
    ];
    expect(neighborsAtPosition(siblings, { id: 'n', position: 'a1' })).toEqual({ before: 'b', after: 'c' });
    expect(neighborsAtPosition(siblings, { id: 'n', position: 'a' })).toEqual({ before: null, after: 'a' });
    expect(neighborsAtPosition(siblings, { id: 'n', position: 'z' })).toEqual({ before: 'c', after: null });
    expect(neighborsAtPosition(siblings, { id: 'aa', position: 'a0' })).toEqual({ before: 'a', after: 'b' });
    expect(neighborsAtPosition([], { id: 'n', position: 'a0' })).toEqual({ before: null, after: null });
    expect(sitsInGapOf(siblings, { id: 'n', position: 'a5' }, 'a9')).toBe(true);
    expect(sitsInGapOf(siblings, { id: 'n', position: 'a5' }, 'a1')).toBe(false);
  });
});
