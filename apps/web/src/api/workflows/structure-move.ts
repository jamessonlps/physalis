import type { QueryClient } from '@tanstack/react-query';
import type { AiPolicyChange, HierarchyFolder, HierarchyList, HierarchyOutput, HierarchySpace } from '@physalis/contracts';
import type { HierarchyMoveRequest, HierarchyPolicyChange, HierarchyTarget } from '@physalis/ui';

import type { ApiClient } from '../core/client';
import { isApiError } from '../core/errors';
import { moveDoc } from '../endpoints/docs';
import { fetchHierarchy, moveFolder, moveList, reorderSpace } from '../endpoints/hierarchy';
import { queryKeys } from '../query-keys/index';
import { STRUCTURE_MOVE_INVALIDATIONS } from '../query-keys/structure-move';
import { moveFailureText, moveRefusalText, moveToastText, type MoveRefusalCode } from '../presenters/structure-move';

type Container = HierarchySpace | HierarchyFolder | HierarchyList;

interface TreeMap {
  space: (space: HierarchySpace) => HierarchySpace;
  folder: (folder: HierarchyFolder) => HierarchyFolder;
  list: (list: HierarchyList) => HierarchyList;
}

function mapTree(hierarchy: HierarchyOutput, map: TreeMap): HierarchyOutput {
  const folder = (node: HierarchyFolder): HierarchyFolder => map.folder({ ...node, folders: node.folders.map(folder), lists: node.lists.map(map.list) });
  return { ...hierarchy, spaces: hierarchy.spaces.map((space) => map.space({ ...space, folders: space.folders.map(folder), lists: space.lists.map(map.list) })) };
}

const sameRef = (a: string, b: string) => a.toUpperCase() === b.toUpperCase();

export interface TreePlace {
  spaceId: string;
  parent: HierarchyTarget | null;
  siblings: string[];
}

function folderPlaces(folders: readonly HierarchyFolder[]): { target: HierarchyTarget; container: Container }[] {
  return folders.flatMap((folder) => [
    { target: { kind: 'folder' as const, id: folder.id }, container: folder },
    ...folderPlaces(folder.folders),
    ...folder.lists.map((list) => ({ target: { kind: 'list' as const, id: list.id }, container: list })),
  ]);
}

function containers(hierarchy: HierarchyOutput): { spaceId: string; target: HierarchyTarget; container: Container }[] {
  return hierarchy.spaces.flatMap((space) => [
    { spaceId: space.id, target: { kind: 'space' as const, id: space.id }, container: space },
    ...[...folderPlaces(space.folders), ...space.lists.map((list) => ({ target: { kind: 'list' as const, id: list.id }, container: list }))].map((entry) => ({
      ...entry,
      spaceId: space.id,
    })),
  ]);
}

function childIds(container: Container, kind: Exclude<HierarchyMoveRequest['kind'], 'space'>): string[] {
  if (kind === 'doc') return container.docs.map((doc) => doc.ref);
  if (kind === 'folder') return 'folders' in container ? container.folders.map((folder) => folder.id) : [];
  return 'lists' in container ? container.lists.map((list) => list.id) : [];
}

export function treePlaceOf(hierarchy: HierarchyOutput, node: { kind: HierarchyMoveRequest['kind']; id: string }): TreePlace | null {
  if (node.kind === 'space') {
    return hierarchy.spaces.some((space) => space.id === node.id) ? { spaceId: node.id, parent: null, siblings: hierarchy.spaces.map((space) => space.id) } : null;
  }
  for (const entry of containers(hierarchy)) {
    const siblings = childIds(entry.container, node.kind);
    if (siblings.some((id) => (node.kind === 'doc' ? sameRef(id, node.id) : id === node.id))) return { spaceId: entry.spaceId, parent: entry.target, siblings };
  }
  return null;
}

function containerOf(hierarchy: HierarchyOutput, target: HierarchyTarget): { spaceId: string; container: Container } | null {
  return containers(hierarchy).find((entry) => entry.target.kind === target.kind && entry.target.id === target.id) ?? null;
}

function insertBeside<T>(items: readonly T[], item: T, idOf: (value: T) => string, move: HierarchyMoveRequest): T[] {
  const next = [...items];
  const before = move.beforeId === null ? -1 : next.findIndex((value) => idOf(value) === move.beforeId);
  const after = move.afterId === null ? -1 : next.findIndex((value) => idOf(value) === move.afterId);
  const at = before >= 0 ? before + 1 : after >= 0 ? after : next.length;
  next.splice(at, 0, item);
  return next;
}

const isTarget = (target: HierarchyTarget | null, kind: HierarchyTarget['kind'], id: string) => target?.kind === kind && target.id === id;

function withMovedDoc(hierarchy: HierarchyOutput, move: HierarchyMoveRequest): HierarchyOutput {
  const doc = containers(hierarchy)
    .flatMap(({ container }) => container.docs)
    .find((candidate) => sameRef(candidate.ref, move.id));
  if (doc === undefined) return hierarchy;
  const take = <C extends Container>(container: C): C => ({ ...container, docs: container.docs.filter((candidate) => !sameRef(candidate.ref, move.id)) });
  const put =
    (kind: HierarchyTarget['kind']) =>
    <C extends Container>(container: C): C =>
      isTarget(move.parent, kind, container.id) ? { ...container, docs: insertBeside(container.docs, doc, (value) => value.ref, move) } : container;
  const without = mapTree(hierarchy, { space: take, folder: take, list: take });
  return mapTree(without, { space: put('space'), folder: put('folder'), list: put('list') });
}

function withMovedList(hierarchy: HierarchyOutput, move: HierarchyMoveRequest): HierarchyOutput {
  const list = containers(hierarchy)
    .flatMap(({ container }) => ('lists' in container ? container.lists : []))
    .find((candidate) => candidate.id === move.id);
  if (list === undefined) return hierarchy;
  const take = <C extends HierarchySpace | HierarchyFolder>(container: C): C => ({ ...container, lists: container.lists.filter((candidate) => candidate.id !== move.id) });
  const put =
    (kind: HierarchyTarget['kind']) =>
    <C extends HierarchySpace | HierarchyFolder>(container: C): C =>
      isTarget(move.parent, kind, container.id) ? { ...container, lists: insertBeside(container.lists, list, (value) => value.id, move) } : container;
  const same = (value: HierarchyList) => value;
  const without = mapTree(hierarchy, { space: take, folder: take, list: same });
  return mapTree(without, { space: put('space'), folder: put('folder'), list: same });
}

function withMovedFolder(hierarchy: HierarchyOutput, move: HierarchyMoveRequest): HierarchyOutput {
  const folder = containers(hierarchy)
    .flatMap(({ container }) => ('folders' in container ? container.folders : []))
    .find((candidate) => candidate.id === move.id);
  if (folder === undefined) return hierarchy;
  const take = <C extends HierarchySpace | HierarchyFolder>(container: C): C => ({ ...container, folders: container.folders.filter((candidate) => candidate.id !== move.id) });
  const put =
    (kind: HierarchyTarget['kind']) =>
    <C extends HierarchySpace | HierarchyFolder>(container: C): C =>
      isTarget(move.parent, kind, container.id) ? { ...container, folders: insertBeside(container.folders, folder, (value) => value.id, move) } : container;
  const same = (value: HierarchyList) => value;
  const without = mapTree(hierarchy, { space: take, folder: take, list: same });
  return mapTree(without, { space: put('space'), folder: put('folder'), list: same });
}

export function hierarchyWithMoved(before: HierarchyOutput, move: HierarchyMoveRequest): HierarchyOutput {
  if (move.kind !== 'space' && (move.parent === null || containerOf(before, move.parent) === null)) return before;
  switch (move.kind) {
    case 'space': {
      const space = before.spaces.find((candidate) => candidate.id === move.id);
      if (space === undefined) return before;
      return { ...before, spaces: insertBeside(before.spaces.filter((candidate) => candidate !== space), space, (value) => value.id, move) };
    }
    case 'folder':
      return withMovedFolder(before, move);
    case 'list':
      return withMovedList(before, move);
    case 'doc':
      return withMovedDoc(before, move);
  }
}

const policyOf = (localOnly: boolean): AiPolicyChange['from'] => (localOnly ? 'local_only' : 'allowed');

function aiPolicyChangeOf(change: HierarchyPolicyChange | null): AiPolicyChange | null {
  return change === null ? null : { from: policyOf(change.fromLocalOnly), to: policyOf(change.toLocalOnly) };
}

function docIdOf(hierarchy: HierarchyOutput, ref: string | null): string | null {
  if (ref === null) return null;
  for (const { container } of containers(hierarchy)) {
    const found = container.docs.find((doc) => sameRef(doc.ref, ref));
    if (found !== undefined) return found.id;
  }
  return null;
}

export async function sendStructureMove(client: ApiClient, workspaceId: string, hierarchy: HierarchyOutput, move: HierarchyMoveRequest): Promise<'sent' | 'no-destination'> {
  if (move.kind === 'space') {
    await reorderSpace(client, workspaceId, move.id, { beforeSpaceId: move.beforeId, afterSpaceId: move.afterId });
    return 'sent';
  }
  const destination = move.parent === null ? null : containerOf(hierarchy, move.parent);
  if (move.parent === null || destination === null) return 'no-destination';
  const aiPolicyChange = aiPolicyChangeOf(move.policyChange);
  if (move.kind === 'doc') {
    const location = { kind: move.parent.kind, id: move.parent.id };
    await moveDoc(client, workspaceId, move.id, { location, beforeDocId: docIdOf(hierarchy, move.beforeId), afterDocId: docIdOf(hierarchy, move.afterId), aiPolicyChange });
    return 'sent';
  }
  if (move.parent.kind === 'list') return 'no-destination';
  const folderId = move.parent.kind === 'folder' ? move.parent.id : null;
  if (move.kind === 'folder') {
    await moveFolder(client, workspaceId, move.id, { spaceId: destination.spaceId, parentFolderId: folderId, beforeFolderId: move.beforeId, afterFolderId: move.afterId, aiPolicyChange });
  } else {
    await moveList(client, workspaceId, move.id, { spaceId: destination.spaceId, folderId, beforeListId: move.beforeId, afterListId: move.afterId, aiPolicyChange });
  }
  return 'sent';
}

export type MoveFailure = { kind: 'reconfirm' } | { kind: 'refused'; code: MoveRefusalCode } | { kind: 'failed'; traceId: string | null };

const VALIDATION_CODES = ['folder_too_deep', 'folder_cycle', 'folder_outside_space'] as const;

export function classifyMoveError(error: unknown): MoveFailure {
  if (!isApiError(error)) return { kind: 'failed', traceId: null };
  const codes = error.issues.map((issue) => issue.code);
  if (codes.includes('ai_policy_change_unconfirmed')) return { kind: 'reconfirm' };
  const known = VALIDATION_CODES.find((code) => codes.includes(code));
  if (known !== undefined) return { kind: 'refused', code: known };
  if (error.kind === 'not-found') return { kind: 'refused', code: 'not_found' };
  if (error.kind === 'conflict' && error.reason === 'order') return { kind: 'refused', code: 'order' };
  return { kind: 'failed', traceId: error.traceId };
}

function reversed(change: HierarchyPolicyChange | null): HierarchyPolicyChange | null {
  return change === null ? null : { fromLocalOnly: change.toLocalOnly, toLocalOnly: change.fromLocalOnly };
}

export function undoPlanOf(before: HierarchyOutput, move: HierarchyMoveRequest): HierarchyMoveRequest | null {
  const place = treePlaceOf(before, move);
  if (place === null) return null;
  const index = place.siblings.findIndex((id) => (move.kind === 'doc' ? sameRef(id, move.id) : id === move.id));
  return {
    kind: move.kind,
    id: move.id,
    parent: place.parent,
    beforeId: place.siblings[index - 1] ?? null,
    afterId: place.siblings[index + 1] ?? null,
    policyChange: reversed(move.policyChange),
  };
}

export function destinationNameOf(before: HierarchyOutput, move: HierarchyMoveRequest): string | null {
  const place = treePlaceOf(before, move);
  if (move.parent === null || place === null || (place.parent?.kind === move.parent.kind && place.parent.id === move.parent.id)) return null;
  return containerOf(before, move.parent)?.container.name ?? null;
}

export function withCurrentPolicy(hierarchy: HierarchyOutput, move: HierarchyMoveRequest, localOnly: ReadonlySet<string>): HierarchyMoveRequest {
  const from = treePlaceOf(hierarchy, move)?.spaceId ?? null;
  const to = move.parent === null ? null : (containerOf(hierarchy, move.parent)?.spaceId ?? null);
  if (from === null || to === null || from === to || localOnly.has(from) === localOnly.has(to)) return { ...move, policyChange: null };
  return { ...move, policyChange: { fromLocalOnly: localOnly.has(from), toLocalOnly: localOnly.has(to) } };
}

export interface StructureMoveQueue {
  run<T>(workspaceId: string, send: () => Promise<T>): Promise<T>;
}

export function createStructureMoveQueue(): StructureMoveQueue {
  const tails = new Map<string, Promise<unknown>>();
  return {
    run(workspaceId, send) {
      const result = (tails.get(workspaceId) ?? Promise.resolve()).then(send);
      const tail = result.catch(() => undefined);
      tails.set(workspaceId, tail);
      void tail.then(() => {
        if (tails.get(workspaceId) === tail) tails.delete(workspaceId);
      });
      return result;
    },
  };
}

export type StructureMoveResult =
  | { ok: true; message: string; description: string | null; undo: HierarchyMoveRequest | null }
  | { ok: false; reason: 'reconfirm'; request: HierarchyMoveRequest }
  | { ok: false; reason: 'refused' | 'failed'; message: string };

export interface StructureMoveEnv {
  client: ApiClient;
  queryClient: QueryClient;
  queue: StructureMoveQueue;
  workspaceId: string;
  readLocalOnly: () => Promise<ReadonlySet<string>>;
}

async function reconfirmed(env: StructureMoveEnv, before: HierarchyOutput, move: HierarchyMoveRequest): Promise<StructureMoveResult> {
  try {
    return { ok: false, reason: 'reconfirm', request: withCurrentPolicy(before, move, await env.readLocalOnly()) };
  } catch (error) {
    return { ok: false, reason: 'failed', message: moveFailureText(isApiError(error) ? error.traceId : null) };
  }
}

export async function moveStructure(env: StructureMoveEnv, move: HierarchyMoveRequest): Promise<StructureMoveResult> {
  const { queryClient, workspaceId } = env;
  const key = queryKeys.hierarchy(workspaceId);
  await queryClient.cancelQueries({ queryKey: key });
  const before = await queryClient.query({ queryKey: key, queryFn: ({ signal }) => fetchHierarchy(env.client, workspaceId, signal), staleTime: 'static' });
  const undo = undoPlanOf(before, move);
  const destination = destinationNameOf(before, move);
  queryClient.setQueryData(key, hierarchyWithMoved(before, move));
  try {
    const sent = await env.queue.run(workspaceId, () => sendStructureMove(env.client, workspaceId, before, move));
    if (sent === 'no-destination') {
      queryClient.setQueryData(key, before);
      return { ok: false, reason: 'refused', message: moveRefusalText('not_found') };
    }
    return { ok: true, message: moveToastText(move.kind, destination), description: move.kind === 'folder' ? destination : null, undo };
  } catch (error) {
    queryClient.setQueryData(key, before);
    const failure = classifyMoveError(error);
    if (failure.kind === 'reconfirm') return await reconfirmed(env, before, move);
    if (failure.kind === 'refused') return { ok: false, reason: 'refused', message: moveRefusalText(failure.code) };
    return { ok: false, reason: 'failed', message: moveFailureText(failure.traceId) };
  } finally {
    await Promise.all(STRUCTURE_MOVE_INVALIDATIONS[move.kind](workspaceId).map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  }
}
