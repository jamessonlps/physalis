import { FOLDER_MAX_DEPTH } from '@physalis/contracts';
import type { HierarchyMoveRequest, HierarchyTarget } from '@physalis/ui';

import type { MoveRefusalCode } from '../../../api/presenters/structure-move';
import { childFolders, folderPath } from './folders';
import type { AppState, DocRecord, FolderRecord, ListRecord, SpaceRecord } from './types';

export type MockMoveOutcome =
  | { ok: true; state: AppState; undo: HierarchyMoveRequest; destination: string | null }
  | { ok: false; code: MoveRefusalCode; current: HierarchyMoveRequest['policyChange'] };

const refuse = (code: MoveRefusalCode, current: HierarchyMoveRequest['policyChange'] = null): MockMoveOutcome => ({ ok: false, code, current });

function placeInArray<T extends { id: string }>(items: readonly T[], node: T, move: HierarchyMoveRequest, siblings: readonly T[]): T[] {
  const rest = items.filter((item) => item.id !== node.id);
  const anchor = (id: string | null) => (id === null ? -1 : rest.findIndex((item) => item.id === id));
  const before = anchor(move.beforeId);
  const after = anchor(move.afterId);
  const last = siblings.length === 0 ? -1 : anchor(siblings[siblings.length - 1]?.id ?? null);
  const at = before >= 0 ? before + 1 : after >= 0 ? after : last >= 0 ? last + 1 : rest.length;
  rest.splice(at, 0, node);
  return rest;
}

function neighborsFit(siblings: readonly string[], move: HierarchyMoveRequest): boolean {
  const rest = siblings.filter((id) => id !== move.id);
  const before = move.beforeId === null ? -1 : rest.indexOf(move.beforeId);
  const after = move.afterId === null ? rest.length : rest.indexOf(move.afterId);
  if ((move.beforeId !== null && before < 0) || (move.afterId !== null && after < 0)) return false;
  if (move.beforeId !== null && move.beforeId === move.afterId) return false;
  return after === before + 1;
}

function undoOf(move: HierarchyMoveRequest, parent: HierarchyTarget | null, siblings: readonly string[]): HierarchyMoveRequest {
  const index = siblings.indexOf(move.id);
  const change = move.policyChange;
  return {
    kind: move.kind,
    id: move.id,
    parent,
    beforeId: siblings[index - 1] ?? null,
    afterId: siblings[index + 1] ?? null,
    policyChange: change === null ? null : { fromLocalOnly: change.toLocalOnly, toLocalOnly: change.fromLocalOnly },
  };
}

function containerOf(state: AppState, target: HierarchyTarget): { spaceId: string; name: string } | null {
  if (target.kind === 'space') {
    const space = state.spaces.find((item) => item.id === target.id);
    return space === undefined ? null : { spaceId: space.id, name: space.name };
  }
  const found = target.kind === 'folder' ? state.folders.find((item) => item.id === target.id) : state.lists.find((item) => item.id === target.id);
  return found === undefined ? null : { spaceId: found.spaceId, name: found.name };
}

function policyRefusal(fromSpace: string, toSpace: string, move: HierarchyMoveRequest, localOnly: ReadonlySet<string>): MockMoveOutcome | null {
  if (fromSpace === toSpace || localOnly.has(fromSpace) === localOnly.has(toSpace)) return null;
  const current = { fromLocalOnly: localOnly.has(fromSpace), toLocalOnly: localOnly.has(toSpace) };
  const given = move.policyChange;
  if (given?.fromLocalOnly === current.fromLocalOnly && given.toLocalOnly === current.toLocalOnly) return null;
  return refuse('ai_policy_change_unconfirmed', current);
}

function heightOf(folders: readonly FolderRecord[], folder: FolderRecord): number {
  return 1 + Math.max(0, ...childFolders(folders, folder.spaceId, folder.id).map((child) => heightOf(folders, child)));
}

function subtreeOf(folders: readonly FolderRecord[], folder: FolderRecord): FolderRecord[] {
  return [folder, ...childFolders(folders, folder.spaceId, folder.id).flatMap((child) => subtreeOf(folders, child))];
}

const sameParent = (a: HierarchyTarget | null, b: HierarchyTarget | null) => a?.kind === b?.kind && a?.id === b?.id;

function moveSpace(state: AppState, move: HierarchyMoveRequest): MockMoveOutcome {
  const space = state.spaces.find((item) => item.id === move.id);
  if (space === undefined) return refuse('not_found');
  const ids = state.spaces.map((item) => item.id);
  if (!neighborsFit(ids, move)) return refuse('order');
  const spaces: SpaceRecord[] = placeInArray(state.spaces, space, move, state.spaces);
  return { ok: true, state: { ...state, spaces }, undo: undoOf(move, null, ids), destination: null };
}

function moveFolderIn(state: AppState, move: HierarchyMoveRequest, target: HierarchyTarget, localOnly: ReadonlySet<string>): MockMoveOutcome {
  const folder = state.folders.find((item) => item.id === move.id);
  const destination = containerOf(state, target);
  if (folder === undefined || destination === null) return refuse('not_found');
  if (target.kind === 'list') return refuse('not_found');
  const parentFolderId = target.kind === 'folder' ? target.id : null;
  const subtree = subtreeOf(state.folders, folder);
  if (parentFolderId !== null && subtree.some((item) => item.id === parentFolderId)) return refuse('folder_cycle');
  if (folderPath(state.folders, parentFolderId).length + heightOf(state.folders, folder) > FOLDER_MAX_DEPTH) return refuse('folder_too_deep');
  const policy = policyRefusal(folder.spaceId, destination.spaceId, move, localOnly);
  if (policy !== null) return policy;
  const siblings = childFolders(state.folders, destination.spaceId, parentFolderId);
  if (!neighborsFit(siblings.map((item) => item.id), move)) return refuse('order');
  const before: HierarchyTarget = folder.parentFolderId === null ? { kind: 'space', id: folder.spaceId } : { kind: 'folder', id: folder.parentFolderId };
  const origin = childFolders(state.folders, folder.spaceId, folder.parentFolderId).map((item) => item.id);
  const inSubtree = new Set(subtree.map((item) => item.id));
  const moved: FolderRecord = { ...folder, spaceId: destination.spaceId, parentFolderId };
  const folders = placeInArray(
    state.folders.map((item) => (inSubtree.has(item.id) && item.id !== folder.id ? { ...item, spaceId: destination.spaceId } : item)),
    moved,
    move,
    siblings.filter((item) => item.id !== folder.id),
  );
  const lists: ListRecord[] = state.lists.map((list) => (list.folderId !== null && inSubtree.has(list.folderId) ? { ...list, spaceId: destination.spaceId } : list));
  return { ok: true, state: { ...state, folders, lists }, undo: undoOf(move, before, origin), destination: sameParent(before, target) ? null : destination.name };
}

function moveListIn(state: AppState, move: HierarchyMoveRequest, target: HierarchyTarget, localOnly: ReadonlySet<string>): MockMoveOutcome {
  const list = state.lists.find((item) => item.id === move.id);
  const destination = containerOf(state, target);
  if (list === undefined || destination === null || target.kind === 'list') return refuse('not_found');
  const folderId = target.kind === 'folder' ? target.id : null;
  const policy = policyRefusal(list.spaceId, destination.spaceId, move, localOnly);
  if (policy !== null) return policy;
  const siblingsOf = (spaceId: string, folder: string | null) => state.lists.filter((item) => item.spaceId === spaceId && item.folderId === folder);
  const siblings = siblingsOf(destination.spaceId, folderId);
  if (!neighborsFit(siblings.map((item) => item.id), move)) return refuse('order');
  const before: HierarchyTarget = list.folderId === null ? { kind: 'space', id: list.spaceId } : { kind: 'folder', id: list.folderId };
  const origin = siblingsOf(list.spaceId, list.folderId).map((item) => item.id);
  const lists = placeInArray(state.lists, { ...list, spaceId: destination.spaceId, folderId }, move, siblings.filter((item) => item.id !== list.id));
  return { ok: true, state: { ...state, lists }, undo: undoOf(move, before, origin), destination: sameParent(before, target) ? null : destination.name };
}

function spaceOfDoc(state: AppState, doc: DocRecord): string | null {
  return containerOf(state, doc.location)?.spaceId ?? null;
}

function moveDocIn(state: AppState, move: HierarchyMoveRequest, target: HierarchyTarget, localOnly: ReadonlySet<string>): MockMoveOutcome {
  const doc = state.docs.find((item) => item.id === move.id);
  const destination = containerOf(state, target);
  const fromSpace = doc === undefined ? null : spaceOfDoc(state, doc);
  if (doc === undefined || destination === null || fromSpace === null) return refuse('not_found');
  const policy = policyRefusal(fromSpace, destination.spaceId, move, localOnly);
  if (policy !== null) return policy;
  const inPlace = (place: HierarchyTarget) =>
    state.docs.filter((item) => item.location.kind === place.kind && item.location.id === place.id).sort((a, b) => a.position - b.position);
  const siblings = inPlace(target);
  if (!neighborsFit(siblings.map((item) => item.id), move)) return refuse('order');
  const others = siblings.filter((item) => item.id !== doc.id);
  const at = move.beforeId === null ? -1 : others.findIndex((item) => item.id === move.beforeId);
  const lower = others[at]?.position ?? null;
  const upper = others[at + 1]?.position ?? null;
  const all = [...state.docs, ...state.archivedDocs.map((entry) => entry.doc), ...state.trashedDocs.map((entry) => entry.doc)];
  const end = Math.max(-1, ...all.filter((item) => item.location.kind === target.kind && item.location.id === target.id && item.id !== doc.id).map((item) => item.position)) + 1;
  const position = upper === null ? Math.max(end, (lower ?? -1) + 1) : lower === null ? upper - 1 : (lower + upper) / 2;
  const origin = inPlace(doc.location).map((item) => item.id);
  const changedPlace = !sameParent(doc.location, target);
  const docs = state.docs.map((item) =>
    item.id === doc.id ? { ...item, location: target, position, ...(changedPlace ? { updatedAt: state.now } : {}) } : item,
  );
  return { ok: true, state: { ...state, docs }, undo: undoOf(move, doc.location, origin), destination: changedPlace ? destination.name : null };
}

export function moveStructureIn(state: AppState, move: HierarchyMoveRequest, localOnly: ReadonlySet<string>): MockMoveOutcome {
  if (move.kind === 'space') return moveSpace(state, move);
  if (move.parent === null) return refuse('not_found');
  if (move.kind === 'folder') return moveFolderIn(state, move, move.parent, localOnly);
  if (move.kind === 'list') return moveListIn(state, move, move.parent, localOnly);
  return moveDocIn(state, move, move.parent, localOnly);
}
