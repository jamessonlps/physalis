import { describe, expect, it } from 'vitest';
import { DOC_OPERATIONS, MoveDocInput, MoveDocResponse } from './docs.ts';
import {
  AI_POLICY_CHANGE_UNCONFIRMED,
  AiPolicyChange,
  FOLDER_CYCLE,
  MoveFolderInput,
  MoveFolderResponse,
  MoveListInput,
  MoveListResponse,
  ReorderSpaceInput,
  ReorderSpaceResponse,
} from './structure.ts';

const SPACE = '019a0000-0000-7000-8000-000000000001';
const OTHER_SPACE = '019a0000-0000-7000-8000-000000000002';
const FOLDER = '019a0000-0000-7000-8000-000000000011';
const SIBLING = '019a0000-0000-7000-8000-000000000012';
const LIST = '019a0000-0000-7000-8000-000000000021';
const DOC = '019a0000-0000-7000-8000-000000000031';

describe('[contracts:move-structure] moving and reordering the structure', () => {
  it('[contracts:move-structure] the new codes are fixed values and move_doc comes right before restore_doc_version, the last one in DOC_OPERATIONS', () => {
    expect(FOLDER_CYCLE).toBe('folder_cycle');
    expect(AI_POLICY_CHANGE_UNCONFIRMED).toBe('ai_policy_change_unconfirmed');
    expect(DOC_OPERATIONS.at(-2)).toBe('move_doc');
    expect(DOC_OPERATIONS.at(-1)).toBe('restore_doc_version');
  });

  it('[contracts:move-structure] reordering a space takes the two neighbors, required and nullable', () => {
    expect(ReorderSpaceInput.parse({ beforeSpaceId: SPACE, afterSpaceId: null })).toEqual({ beforeSpaceId: SPACE, afterSpaceId: null });
    expect(ReorderSpaceInput.safeParse({ beforeSpaceId: SPACE }).success).toBe(false);
    expect(ReorderSpaceInput.safeParse({ afterSpaceId: null }).success).toBe(false);
    expect(ReorderSpaceInput.safeParse({ beforeSpaceId: 'space', afterSpaceId: null }).success).toBe(false);
    expect(ReorderSpaceResponse.parse({ id: SPACE, position: 'a0' })).toEqual({ id: SPACE });
  });

  it('[contracts:move-structure] moving a folder takes the destination, the neighbors and an optional policy change', () => {
    const base = { spaceId: SPACE, parentFolderId: null, beforeFolderId: null, afterFolderId: SIBLING };
    expect(MoveFolderInput.parse(base)).toEqual(base);
    expect(MoveFolderInput.parse({ ...base, aiPolicyChange: null }).aiPolicyChange).toBeNull();
    expect(MoveFolderInput.parse({ ...base, aiPolicyChange: { from: 'allowed', to: 'local_only' } }).aiPolicyChange).toEqual({ from: 'allowed', to: 'local_only' });
    expect(MoveFolderInput.safeParse({ ...base, aiPolicyChange: { from: 'allowed', to: 'cloud' } }).success).toBe(false);
    expect(MoveFolderInput.safeParse({ ...base, aiPolicyChange: { from: 'allowed' } }).success).toBe(false);
    for (const field of ['parentFolderId', 'beforeFolderId', 'afterFolderId', 'spaceId'] as const) {
      const rest = Object.fromEntries(Object.entries(base).filter(([key]) => key !== field));
      expect(MoveFolderInput.safeParse(rest).success, field).toBe(false);
    }
    expect(MoveFolderResponse.parse({ id: FOLDER, spaceId: OTHER_SPACE, parentFolderId: null })).toEqual({ id: FOLDER, spaceId: OTHER_SPACE, parentFolderId: null });
    expect(MoveFolderResponse.safeParse({ id: FOLDER, spaceId: OTHER_SPACE }).success).toBe(false);
  });

  it('[contracts:move-structure] moving a list takes the space, the folder and the neighbors', () => {
    const base = { spaceId: SPACE, folderId: FOLDER, beforeListId: LIST, afterListId: null };
    expect(MoveListInput.parse(base)).toEqual(base);
    expect(MoveListInput.parse({ ...base, aiPolicyChange: { from: 'local_only', to: 'allowed' } }).aiPolicyChange).toEqual({ from: 'local_only', to: 'allowed' });
    for (const field of ['folderId', 'beforeListId', 'afterListId', 'spaceId'] as const) {
      const rest = Object.fromEntries(Object.entries(base).filter(([key]) => key !== field));
      expect(MoveListInput.safeParse(rest).success, field).toBe(false);
    }
    expect(MoveListResponse.parse({ id: LIST, spaceId: SPACE, folderId: null })).toEqual({ id: LIST, spaceId: SPACE, folderId: null });
  });

  it('[contracts:move-structure] moving a doc takes a DocLocation and doc ids as neighbors', () => {
    const base = { location: { kind: 'list', id: LIST }, beforeDocId: null, afterDocId: DOC };
    expect(MoveDocInput.parse(base)).toEqual(base);
    expect(MoveDocInput.safeParse({ ...base, location: { kind: 'task', id: LIST } }).success).toBe(false);
    expect(MoveDocInput.safeParse({ ...base, afterDocId: 'DOC-3' }).success).toBe(false);
    expect(MoveDocInput.safeParse({ location: base.location, beforeDocId: null }).success).toBe(false);
    expect(MoveDocInput.parse({ ...base, aiPolicyChange: { from: 'allowed', to: 'local_only' } }).aiPolicyChange?.to).toBe('local_only');
    expect(MoveDocResponse.parse({ id: DOC, ref: 'DOC-3', location: { kind: 'space', id: SPACE } })).toEqual({ id: DOC, ref: 'DOC-3', location: { kind: 'space', id: SPACE } });
    expect(MoveDocResponse.safeParse({ id: DOC, ref: 'TASK-3', location: { kind: 'space', id: SPACE } }).success).toBe(false);
  });

  it('[contracts:move-structure] the policy change only takes the two known policies', () => {
    expect(AiPolicyChange.parse({ from: 'local_only', to: 'local_only' })).toEqual({ from: 'local_only', to: 'local_only' });
    expect(AiPolicyChange.safeParse({ from: 'allowed', to: 'cloud' }).success).toBe(false);
  });
});
