import { describe, expect, it } from 'vitest';
import { DomainFailure, requestHash } from '../../../shared/domain/index.ts';
import {
  assertFolderInGivenSpace,
  assertNoFolderCycle,
  assertSubtreeFits,
  decidePolicyChange,
  isFolderCycle,
  MOVE_FOLDER_OPERATION,
  MOVE_LIST_OPERATION,
  normalizeMoveFolderInput,
  normalizeMoveListInput,
  normalizeReorderSpaceInput,
  planSiblingPlacement,
  REORDER_SPACE_OPERATION,
  subtreeFits,
  subtreeHeight,
} from './move-structure.ts';

const id = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;

function failureOf(thunk: () => unknown): unknown {
  try {
    thunk();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  return undefined;
}

const issue = (path: string, code: string) => ({ kind: 'validation', issues: [{ path: [path], code }] });
const order = { kind: 'conflict', reason: 'order' };

describe('[core:move-structure-rules] the pure rules of moving the structure', () => {
  it('[core:move-structure-rules] the operation names', () => {
    expect([REORDER_SPACE_OPERATION, MOVE_FOLDER_OPERATION, MOVE_LIST_OPERATION]).toEqual(['reorder_space', 'move_folder', 'move_list']);
  });

  it('[core:move-structure-rules] the normalized requests carry every field, and an absent and a null policy change hash the same', () => {
    const folder = { spaceId: id(1), parentFolderId: null, beforeFolderId: null, afterFolderId: id(3) };
    const absent = normalizeMoveFolderInput(id(2), folder);
    const nulled = normalizeMoveFolderInput(id(2), { ...folder, aiPolicyChange: null });
    expect(absent).toEqual({ folderId: id(2), ...folder, aiPolicyChange: null });
    expect(requestHash(MOVE_FOLDER_OPERATION, absent)).toBe(requestHash(MOVE_FOLDER_OPERATION, nulled));
    const confirmed = normalizeMoveFolderInput(id(2), { ...folder, aiPolicyChange: { from: 'allowed', to: 'local_only' } });
    expect(confirmed.aiPolicyChange).toEqual({ from: 'allowed', to: 'local_only' });
    expect(requestHash(MOVE_FOLDER_OPERATION, confirmed)).not.toBe(requestHash(MOVE_FOLDER_OPERATION, absent));

    const list = { spaceId: id(1), folderId: id(4), beforeListId: id(5), afterListId: null };
    expect(normalizeMoveListInput(id(6), list)).toEqual({ listId: id(6), ...list, aiPolicyChange: null });
    expect(normalizeMoveListInput(id(6), { ...list, aiPolicyChange: { from: 'local_only', to: 'allowed' } }).aiPolicyChange).toEqual({ from: 'local_only', to: 'allowed' });
    expect(normalizeReorderSpaceInput(id(1), { beforeSpaceId: null, afterSpaceId: id(7) })).toEqual({ spaceId: id(1), beforeSpaceId: null, afterSpaceId: id(7) });

    expect(failureOf(() => normalizeMoveFolderInput('folder', folder))).toMatchObject({ kind: 'validation', issues: [{ path: ['folderId'] }] });
    expect(failureOf(() => normalizeMoveListInput('list', list))).toMatchObject({ kind: 'validation', issues: [{ path: ['listId'] }] });
    expect(failureOf(() => normalizeReorderSpaceInput('space', { beforeSpaceId: null, afterSpaceId: null }))).toMatchObject({ kind: 'validation', issues: [{ path: ['spaceId'] }] });
  });

  it('[core:move-structure-rules] the cycle: the new parent is the folder itself or a descendant, directly or not', () => {
    const folder = id(2);
    expect(isFolderCycle([folder], folder)).toBe(true);
    expect(isFolderCycle([id(1), folder, id(3)], folder)).toBe(true);
    expect(isFolderCycle([id(1), folder, id(3), id(4)], folder)).toBe(true);
    expect(isFolderCycle([id(1)], folder)).toBe(false);
    expect(isFolderCycle([], folder)).toBe(false);
    expect(failureOf(() => { assertNoFolderCycle([folder, id(3)], folder); })).toEqual(issue('parentFolderId', 'folder_cycle'));
    expect(failureOf(() => { assertNoFolderCycle([id(3)], folder); })).toBeUndefined();
  });

  it('[core:move-structure-rules] the height: the level of the parent plus the height of the subtree is at most 4', () => {
    expect(subtreeHeight(1, 1)).toBe(1);
    expect(subtreeHeight(2, 4)).toBe(3);
    expect(subtreeFits(1, 3)).toBe(true);
    expect(subtreeFits(2, 3)).toBe(false);
    expect(subtreeFits(0, 4)).toBe(true);
    expect(subtreeFits(3, 1)).toBe(true);
    expect(subtreeFits(4, 1)).toBe(false);
    expect(subtreeFits(0, subtreeHeight(1, 4))).toBe(true);
    expect(subtreeFits(1, subtreeHeight(1, 4))).toBe(false);
    expect(failureOf(() => { assertSubtreeFits(3, 2); })).toEqual(issue('parentFolderId', 'folder_too_deep'));
    expect(failureOf(() => { assertSubtreeFits(2, 2); })).toBeUndefined();
  });

  it('[core:move-structure-rules] a parent or a folder in another space is folder_outside_space, on its field', () => {
    expect(failureOf(() => { assertFolderInGivenSpace(id(1), id(2), 'parentFolderId'); })).toEqual(issue('parentFolderId', 'folder_outside_space'));
    expect(failureOf(() => { assertFolderInGivenSpace(id(1), id(2), 'folderId'); })).toEqual(issue('folderId', 'folder_outside_space'));
    expect(failureOf(() => { assertFolderInGivenSpace(id(1), id(1), 'folderId'); })).toBeUndefined();
  });

  it('[core:move-structure-rules] the policy decision: no change ignores the field; a change needs exactly the change confirmed', () => {
    const unconfirmed = issue('aiPolicyChange', 'ai_policy_change_unconfirmed');
    expect(decidePolicyChange('allowed', 'allowed', null)).toEqual({ kind: 'none' });
    expect(decidePolicyChange('local_only', 'local_only', { from: 'allowed', to: 'local_only' })).toEqual({ kind: 'none' });
    expect(decidePolicyChange('allowed', 'allowed', { from: 'allowed', to: 'allowed' })).toEqual({ kind: 'none' });
    expect(decidePolicyChange('allowed', 'local_only', { from: 'allowed', to: 'local_only' })).toEqual({ kind: 'confirmed', from: 'allowed', to: 'local_only' });
    expect(decidePolicyChange('local_only', 'allowed', { from: 'local_only', to: 'allowed' })).toEqual({ kind: 'confirmed', from: 'local_only', to: 'allowed' });
    expect(failureOf(() => decidePolicyChange('allowed', 'local_only', null))).toEqual(unconfirmed);
    expect(failureOf(() => decidePolicyChange('allowed', 'local_only', { from: 'local_only', to: 'allowed' }))).toEqual(unconfirmed);
    expect(failureOf(() => decidePolicyChange('local_only', 'allowed', { from: 'allowed', to: 'allowed' }))).toEqual(unconfirmed);
    expect(failureOf(() => decidePolicyChange('allowed', 'local_only', { from: 'allowed', to: 'allowed' }))).toEqual(unconfirmed);
  });

  it('[core:move-structure-rules] the neighbors: what before and after mean, and the strict refusals of the structure', () => {
    const column = [
      { id: id(1), position: 'a0' },
      { id: id(2), position: 'a1' },
      { id: id(3), position: 'a2' },
    ];
    expect(planSiblingPlacement(column, id(1), { before: id(3), after: null })).toEqual({ unchanged: false, lower: column[2], upper: null });
    expect(planSiblingPlacement(column, id(3), { before: null, after: id(1) })).toEqual({ unchanged: false, lower: null, upper: column[0] });
    expect(planSiblingPlacement(column, id(1), { before: null, after: null })).toEqual({ unchanged: false, lower: column[2], upper: null });
    expect(planSiblingPlacement(column, id(3), { before: id(1), after: id(2) })).toEqual({ unchanged: false, lower: column[0], upper: column[1] });
    expect(planSiblingPlacement(column, id(9), { before: id(1), after: id(3) })).toEqual({ unchanged: false, lower: column[0], upper: column[1] });
    expect(planSiblingPlacement(column, id(2), { before: id(1), after: id(3) }).unchanged).toBe(true);
    expect(planSiblingPlacement(column, id(3), { before: null, after: null }).unchanged).toBe(true);
    expect(failureOf(() => planSiblingPlacement(column, id(2), { before: id(2), after: null }))).toEqual(order);
    expect(failureOf(() => planSiblingPlacement(column, id(2), { before: null, after: id(2) }))).toEqual(order);
    expect(failureOf(() => planSiblingPlacement(column, id(9), { before: id(1), after: id(1) }))).toEqual(order);
    expect(failureOf(() => planSiblingPlacement(column, id(9), { before: id(3), after: id(1) }))).toEqual(order);
    expect(failureOf(() => planSiblingPlacement(column, id(9), { before: id(8), after: null }))).toEqual(order);
  });
});
