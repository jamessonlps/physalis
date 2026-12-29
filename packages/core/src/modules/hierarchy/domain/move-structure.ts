import {
  AgentMoveFolderInput,
  AgentMoveListInput,
  AgentReorderSpaceInput,
  AI_POLICY_CHANGE_UNCONFIRMED,
  conflict,
  FOLDER_CYCLE,
  FOLDER_MAX_DEPTH,
  FOLDER_OUTSIDE_SPACE,
  FOLDER_TOO_DEEP,
  FolderId,
  ListId,
  MoveFolderInput,
  MoveListInput,
  ReorderSpaceInput,
  SpaceId,
  validation,
  type AiPolicy,
  type AiPolicyChange,
} from '@physalis/contracts';
import {
  comparePositioned,
  DomainFailure,
  parseOrFail,
  planPlacement,
  type CanonicalValue,
  type NeighborPair,
  type NeighborPlacement,
  type Positioned,
} from '../../../shared/domain/index.ts';

export const REORDER_SPACE_OPERATION = 'reorder_space';
export const MOVE_FOLDER_OPERATION = 'move_folder';
export const MOVE_LIST_OPERATION = 'move_list';

export type NormalizedPolicyChange = { readonly from: AiPolicy; readonly to: AiPolicy } | null;

export type NormalizedReorderSpace = { readonly spaceId: SpaceId; readonly beforeSpaceId: SpaceId | null; readonly afterSpaceId: SpaceId | null };
export type NormalizedMoveFolder = {
  readonly folderId: FolderId;
  readonly spaceId: SpaceId;
  readonly parentFolderId: FolderId | null;
  readonly beforeFolderId: FolderId | null;
  readonly afterFolderId: FolderId | null;
  readonly aiPolicyChange: NormalizedPolicyChange;
};
export type NormalizedMoveList = {
  readonly listId: ListId;
  readonly spaceId: SpaceId;
  readonly folderId: FolderId | null;
  readonly beforeListId: ListId | null;
  readonly afterListId: ListId | null;
  readonly aiPolicyChange: NormalizedPolicyChange;
};

export function normalizePolicyChange(change: AiPolicyChange | null | undefined): NormalizedPolicyChange {
  return change === null || change === undefined ? null : { from: change.from, to: change.to };
}

export function normalizeReorderSpaceInput(spaceId: unknown, value: unknown): NormalizedReorderSpace {
  const id = parseOrFail(SpaceId, spaceId, ['spaceId']);
  const parsed = parseOrFail(ReorderSpaceInput, value);
  return { spaceId: id, beforeSpaceId: parsed.beforeSpaceId, afterSpaceId: parsed.afterSpaceId };
}

export function normalizeAgentReorderSpaceInput(spaceId: unknown, value: unknown): NormalizedReorderSpace {
  const id = parseOrFail(SpaceId, spaceId, ['spaceId']);
  const parsed = parseOrFail(AgentReorderSpaceInput, value);
  return { spaceId: id, beforeSpaceId: parsed.beforeSpaceId, afterSpaceId: parsed.afterSpaceId };
}

export function normalizeMoveFolderInput(folderId: unknown, value: unknown): NormalizedMoveFolder {
  const id = parseOrFail(FolderId, folderId, ['folderId']);
  const parsed = parseOrFail(MoveFolderInput, value);
  return {
    folderId: id,
    spaceId: parsed.spaceId,
    parentFolderId: parsed.parentFolderId,
    beforeFolderId: parsed.beforeFolderId,
    afterFolderId: parsed.afterFolderId,
    aiPolicyChange: normalizePolicyChange(parsed.aiPolicyChange),
  };
}

export function normalizeAgentMoveFolderInput(folderId: unknown, value: unknown): NormalizedMoveFolder {
  const id = parseOrFail(FolderId, folderId, ['folderId']);
  const parsed = parseOrFail(AgentMoveFolderInput, value);
  return {
    folderId: id,
    spaceId: parsed.spaceId,
    parentFolderId: parsed.parentFolderId,
    beforeFolderId: parsed.beforeFolderId,
    afterFolderId: parsed.afterFolderId,
    aiPolicyChange: null,
  };
}

export function normalizeMoveListInput(listId: unknown, value: unknown): NormalizedMoveList {
  const id = parseOrFail(ListId, listId, ['listId']);
  const parsed = parseOrFail(MoveListInput, value);
  return {
    listId: id,
    spaceId: parsed.spaceId,
    folderId: parsed.folderId,
    beforeListId: parsed.beforeListId,
    afterListId: parsed.afterListId,
    aiPolicyChange: normalizePolicyChange(parsed.aiPolicyChange),
  };
}

export function normalizeAgentMoveListInput(listId: unknown, value: unknown): NormalizedMoveList {
  const id = parseOrFail(ListId, listId, ['listId']);
  const parsed = parseOrFail(AgentMoveListInput, value);
  return {
    listId: id,
    spaceId: parsed.spaceId,
    folderId: parsed.folderId,
    beforeListId: parsed.beforeListId,
    afterListId: parsed.afterListId,
    aiPolicyChange: null,
  };
}

export type MoveSnapshot = { readonly [key: string]: CanonicalValue | undefined };

function without(value: MoveSnapshot, key: string): MoveSnapshot {
  return Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
}

export function agentMoveHash(request: MoveSnapshot): MoveSnapshot {
  return without(request, 'aiPolicyChange');
}

export interface MoveActivity {
  readonly operation: string;
  readonly itemId: string | null;
  readonly before: MoveSnapshot;
  readonly after: MoveSnapshot;
  readonly revision: null;
}

export function moveActivity(operation: string, itemId: string | null, outcome: { readonly before: MoveSnapshot; readonly after: MoveSnapshot }): MoveActivity {
  return { operation, itemId, before: without(outcome.before, 'archivedAt'), after: without(outcome.after, 'archivedAt'), revision: null };
}

export function assertFolderInGivenSpace(folderSpaceId: string, spaceId: string, field: 'parentFolderId' | 'folderId'): void {
  if (folderSpaceId !== spaceId) throw new DomainFailure(validation([{ path: [field], code: FOLDER_OUTSIDE_SPACE }]));
}

export function isFolderCycle(parentPath: readonly string[], folderId: string): boolean {
  return parentPath.includes(folderId);
}

export function assertNoFolderCycle(parentPath: readonly string[], folderId: string): void {
  if (isFolderCycle(parentPath, folderId)) throw new DomainFailure(validation([{ path: ['parentFolderId'], code: FOLDER_CYCLE }]));
}

export function subtreeHeight(folderDepth: number, deepestDepth: number): number {
  return deepestDepth - folderDepth + 1;
}

export function subtreeFits(parentDepth: number, height: number): boolean {
  return parentDepth + height <= FOLDER_MAX_DEPTH;
}

export function assertSubtreeFits(parentDepth: number, height: number): void {
  if (!subtreeFits(parentDepth, height)) throw new DomainFailure(validation([{ path: ['parentFolderId'], code: FOLDER_TOO_DEEP }]));
}

export type PolicyDecision = { readonly kind: 'none' } | { readonly kind: 'confirmed'; readonly from: AiPolicy; readonly to: AiPolicy };

export function decidePolicyChange(from: AiPolicy, to: AiPolicy, confirmed: NormalizedPolicyChange): PolicyDecision {
  if (from === to) return { kind: 'none' };
  if (confirmed === null || confirmed.from !== from || confirmed.to !== to) {
    throw new DomainFailure(validation([{ path: ['aiPolicyChange'], code: AI_POLICY_CHANGE_UNCONFIRMED }]));
  }
  return { kind: 'confirmed', from, to };
}

export function planSiblingPlacement(column: readonly Positioned[], id: string, request: NeighborPair): NeighborPlacement {
  if (request.before === id || request.after === id) throw new DomainFailure(conflict('order'));
  if (request.before !== null && request.before === request.after) throw new DomainFailure(conflict('order'));
  return planPlacement(column, id, request);
}

export interface PositionNeighbors {
  readonly before: string | null;
  readonly after: string | null;
}

export function neighborsAtPosition(siblings: readonly Positioned[], node: Positioned): PositionNeighbors {
  const others = siblings.filter((sibling) => sibling.id !== node.id).sort(comparePositioned);
  const found = others.findIndex((sibling) => comparePositioned(sibling, node) > 0);
  const gap = found < 0 ? others.length : found;
  return { before: others[gap - 1]?.id ?? null, after: others[gap]?.id ?? null };
}

export function sitsInGapOf(siblings: readonly Positioned[], node: Positioned, position: string): boolean {
  const now = neighborsAtPosition(siblings, node);
  const then = neighborsAtPosition(siblings, { id: node.id, position });
  return now.before === then.before && now.after === then.after;
}
