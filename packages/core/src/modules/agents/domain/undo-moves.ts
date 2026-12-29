import { AiPolicy, DocLocation, FOLDER_MAX_DEPTH, type UndoMove, type UndoMoveKind } from '@physalis/contracts';
import { z } from 'zod';
import { MOVE_DOC_OPERATION } from '../../docs/domain/doc-move.ts';
import type { MoveBackRequest } from '../../docs/domain/move-back.ts';
import type { NamedPlace } from '../../hierarchy/domain/list-path.ts';
import { MOVE_FOLDER_OPERATION, MOVE_LIST_OPERATION, REORDER_SPACE_OPERATION } from '../../hierarchy/domain/move-structure.ts';
import type { ContainerChildren } from './undo-session.ts';

export const MOVE_UNDO_KINDS = {
  [MOVE_FOLDER_OPERATION]: 'folder',
  [MOVE_LIST_OPERATION]: 'list',
  [MOVE_DOC_OPERATION]: 'doc',
  [REORDER_SPACE_OPERATION]: 'space',
} as const satisfies Record<string, UndoMoveKind>;

export const MOVE_UNDO_OPERATIONS = [MOVE_FOLDER_OPERATION, MOVE_LIST_OPERATION, MOVE_DOC_OPERATION, REORDER_SPACE_OPERATION] as const;

export interface MoveActivityRecord {
  readonly id: string;
  readonly operation: string;
  readonly itemId: string | null;
  readonly before: unknown;
  readonly after: unknown;
}

export interface MoveState {
  readonly place: NamedPlace | null;
  readonly position: string;
}

export interface MoveStep {
  readonly kind: UndoMoveKind;
  readonly id: string;
  readonly ref: string | null;
  readonly before: MoveState;
  readonly after: MoveState;
}

const FolderState = z.object({ id: z.uuid(), spaceId: z.uuid(), parentFolderId: z.uuid().nullable(), position: z.string() });
const ListState = z.object({ id: z.uuid(), spaceId: z.uuid(), folderId: z.uuid().nullable(), position: z.string() });
const DocState = z.object({ id: z.uuid(), ref: z.string(), location: DocLocation, position: z.string() });
const SpaceState = z.object({ id: z.uuid(), position: z.string() });

function containerOf(spaceId: string, folderId: string | null): NamedPlace {
  return folderId === null ? { kind: 'space', id: spaceId } : { kind: 'folder', id: folderId };
}

export function moveStep(activity: Pick<MoveActivityRecord, 'operation' | 'before' | 'after'>): MoveStep {
  const kind = z.enum(MOVE_UNDO_OPERATIONS).transform((operation) => MOVE_UNDO_KINDS[operation]).parse(activity.operation);
  switch (kind) {
    case 'folder': {
      const [before, after] = [FolderState.parse(activity.before), FolderState.parse(activity.after)];
      const state = (value: typeof before): MoveState => ({ place: containerOf(value.spaceId, value.parentFolderId), position: value.position });
      return { kind, id: after.id, ref: null, before: state(before), after: state(after) };
    }
    case 'list': {
      const [before, after] = [ListState.parse(activity.before), ListState.parse(activity.after)];
      const state = (value: typeof before): MoveState => ({ place: containerOf(value.spaceId, value.folderId), position: value.position });
      return { kind, id: after.id, ref: null, before: state(before), after: state(after) };
    }
    case 'doc': {
      const [before, after] = [DocState.parse(activity.before), DocState.parse(activity.after)];
      return { kind, id: after.id, ref: after.ref, before: { place: before.location, position: before.position }, after: { place: after.location, position: after.position } };
    }
    case 'space': {
      const [before, after] = [SpaceState.parse(activity.before), SpaceState.parse(activity.after)];
      return { kind, id: after.id, ref: null, before: { place: null, position: before.position }, after: { place: null, position: after.position } };
    }
  }
}

export function moveKey(kind: UndoMoveKind, id: string): string {
  return `${kind}:${id}`;
}

export function samePlace(a: NamedPlace | null, b: NamedPlace | null): boolean {
  return a === null || b === null ? a === b : a.kind === b.kind && a.id === b.id;
}

export interface MoveGroup {
  readonly kind: UndoMoveKind;
  readonly id: string;
  readonly ref: string | null;
  readonly first: MoveState;
  readonly last: MoveState;
  readonly activityId: string;
  readonly order: number;
}

export function moveGroups(activities: readonly MoveActivityRecord[]): MoveGroup[] {
  const groups = new Map<string, MoveGroup>();
  activities.forEach((entry, order) => {
    const step = moveStep(entry);
    const key = moveKey(step.kind, step.id);
    const known = groups.get(key);
    groups.set(key, { kind: step.kind, id: step.id, ref: step.ref, first: known?.first ?? step.before, last: step.after, activityId: entry.id, order });
  });
  return [...groups.values()].sort((a, b) => a.order - b.order);
}

export interface ForestSpace {
  readonly archived: boolean;
  readonly aiPolicy: AiPolicy;
  readonly name: string;
}

export interface ForestFolder {
  readonly spaceId: string;
  readonly parentFolderId: string | null;
  readonly archived: boolean;
  readonly name: string;
}

export interface ForestList {
  readonly spaceId: string;
  readonly folderId: string | null;
  readonly archived: boolean;
  readonly name: string;
}

export interface ForestDoc {
  readonly location: NamedPlace;
  readonly archived: boolean;
  readonly ref: string;
  readonly title: string;
}

export interface MoveForest {
  readonly spaces: ReadonlyMap<string, ForestSpace>;
  readonly folders: ReadonlyMap<string, ForestFolder>;
  readonly lists: ReadonlyMap<string, ForestList>;
  readonly docs: ReadonlyMap<string, ForestDoc>;
}

export interface MoveUndoInput {
  readonly activities: readonly MoveActivityRecord[];
  readonly forest: MoveForest;
  readonly movedAfter: ReadonlySet<string>;
  readonly inPlace: ReadonlySet<string>;
  readonly createdBySession: ReadonlySet<string>;
  readonly docsBack: ReadonlySet<string>;
  readonly docsOut: ReadonlySet<string>;
  readonly compensated: ReadonlySet<string>;
}

export type PlannedMove = {
  readonly kind: UndoMoveKind;
  readonly id: string;
  readonly ref: string | null;
  readonly name: string;
  readonly from: NamedPlace | null;
  readonly to: NamedPlace | null;
  readonly compensatedActivityId: string;
  readonly request: MoveBackRequest | null;
} & Pick<UndoMove, 'effect' | 'reason'>;

export interface MoveUndoPlan {
  readonly moves: readonly PlannedMove[];
  readonly alreadyUndone: number;
}

class Overlay {
  private readonly movedFolders = new Map<string, Pick<ForestFolder, 'spaceId' | 'parentFolderId'>>();
  private readonly movedLists = new Map<string, Pick<ForestList, 'spaceId' | 'folderId'>>();

  private readonly forest: MoveForest;

  constructor(forest: MoveForest) {
    this.forest = forest;
  }

  folder(id: string): ForestFolder | undefined {
    const base = this.forest.folders.get(id);
    const moved = this.movedFolders.get(id);
    return base === undefined || moved === undefined ? base : { ...base, ...moved };
  }

  list(id: string): ForestList | undefined {
    const base = this.forest.lists.get(id);
    const moved = this.movedLists.get(id);
    return base === undefined || moved === undefined ? base : { ...base, ...moved };
  }

  doc(id: string): ForestDoc | undefined {
    return this.forest.docs.get(id);
  }

  space(id: string): ForestSpace | undefined {
    return this.forest.spaces.get(id);
  }

  ancestry(id: string): string[] {
    const path: string[] = [];
    for (let current: string | null = id; current !== null; ) {
      path.push(current);
      current = this.folder(current)?.parentFolderId ?? null;
    }
    return path;
  }

  folderSpace(id: string): string | undefined {
    const top = this.ancestry(id).reduce((_last, folderId) => folderId, id);
    return this.folder(top)?.spaceId;
  }

  private placeSpace(place: NamedPlace): string | undefined {
    switch (place.kind) {
      case 'space':
        return place.id;
      case 'folder':
        return this.folderSpace(place.id);
      case 'list': {
        const list = this.list(place.id);
        if (list === undefined) return undefined;
        return list.folderId === null ? list.spaceId : this.folderSpace(list.folderId);
      }
    }
  }

  liveSpace(place: NamedPlace): string | null {
    const spaceId = this.placeSpace(place);
    if (spaceId === undefined || this.space(spaceId)?.archived !== false) return null;
    const folderId = place.kind === 'folder' ? place.id : place.kind === 'list' ? this.list(place.id)?.folderId : null;
    if (place.kind === 'list' && this.list(place.id)?.archived !== false) return null;
    const foldersLive = folderId === null || folderId === undefined || this.ancestry(folderId).every((id) => this.folder(id)?.archived === false);
    return foldersLive ? spaceId : null;
  }

  depth(id: string): number {
    return this.ancestry(id).length;
  }

  height(id: string): number {
    const base = this.depth(id);
    let deepest = base;
    for (const folderId of this.forest.folders.keys()) {
      if (this.ancestry(folderId).includes(id)) deepest = Math.max(deepest, this.depth(folderId));
    }
    return deepest - base + 1;
  }

  restore(kind: 'folder' | 'list', id: string, place: NamedPlace, spaceId: string): void {
    const parent = place.kind === 'folder' ? place.id : null;
    if (kind === 'folder') this.movedFolders.set(id, { spaceId, parentFolderId: parent });
    else this.movedLists.set(id, { spaceId, folderId: parent });
  }
}

interface TargetNow {
  readonly place: NamedPlace | null;
  readonly name: string;
  readonly gone: boolean;
}

function targetNow(overlay: Overlay, group: MoveGroup, input: MoveUndoInput): TargetNow | null {
  switch (group.kind) {
    case 'space': {
      const space = overlay.space(group.id);
      return space === undefined ? null : { place: null, name: space.name, gone: space.archived };
    }
    case 'folder': {
      const folder = overlay.folder(group.id);
      if (folder === undefined) return null;
      const place = containerOf(folder.spaceId, folder.parentFolderId);
      return { place, name: folder.name, gone: overlay.liveSpace({ kind: 'folder', id: group.id }) === null };
    }
    case 'list': {
      const list = overlay.list(group.id);
      if (list === undefined) return null;
      return { place: containerOf(list.spaceId, list.folderId), name: list.name, gone: overlay.liveSpace({ kind: 'list', id: group.id }) === null };
    }
    case 'doc': {
      const doc = overlay.doc(group.id);
      if (doc === undefined) return null;
      const archived = input.docsOut.has(group.id) || (doc.archived && !input.docsBack.has(group.id));
      return { place: doc.location, name: doc.title, gone: archived || overlay.liveSpace(doc.location) === null };
    }
  }
}

type MoveConflict = Extract<PlannedMove['reason'], 'would_cycle' | 'too_deep' | 'policy_changed' | 'place_gone'>;

function moveBack(overlay: Overlay, group: MoveGroup, now: TargetNow): { readonly request: MoveBackRequest } | { readonly conflict: MoveConflict } {
  const place = group.first.place;
  if (place === null || now.place === null) return { request: { place: null, position: group.first.position } };
  const spaceId = overlay.liveSpace(place);
  if (spaceId === null) return { conflict: 'place_gone' };
  if (group.kind === 'folder' && place.kind === 'folder') {
    if (overlay.ancestry(place.id).includes(group.id)) return { conflict: 'would_cycle' };
    if (overlay.depth(place.id) + overlay.height(group.id) > FOLDER_MAX_DEPTH) return { conflict: 'too_deep' };
  }
  const current = overlay.liveSpace(now.place);
  if (current === null || overlay.space(spaceId)?.aiPolicy !== overlay.space(current)?.aiPolicy) return { conflict: 'policy_changed' };
  return { request: { place: { ...place, spaceId }, position: group.first.position } };
}

export function planMoveUndo(input: MoveUndoInput): MoveUndoPlan {
  const overlay = new Overlay(input.forest);
  const moves: PlannedMove[] = [];
  let alreadyUndone = 0;
  for (const group of [...moveGroups(input.activities)].reverse()) {
    if (input.createdBySession.has(group.id)) continue;
    if (input.compensated.has(group.activityId)) {
      alreadyUndone += 1;
      continue;
    }
    const key = moveKey(group.kind, group.id);
    const now = targetNow(overlay, group, input);
    if (now === null || now.gone) continue;
    if (samePlace(now.place, group.first.place) && input.inPlace.has(key)) continue;
    const base = { kind: group.kind, id: group.id, ref: group.ref, name: now.name, from: group.first.place, to: now.place, compensatedActivityId: group.activityId };
    if (input.movedAfter.has(key) || !samePlace(now.place, group.last.place)) {
      moves.push({ ...base, effect: 'preserve', reason: 'changed_after_session', request: null });
      continue;
    }
    const back = moveBack(overlay, group, now);
    if ('conflict' in back) {
      moves.push({ ...base, effect: 'conflict', reason: back.conflict, request: null });
      continue;
    }
    if (back.request.place !== null && (group.kind === 'folder' || group.kind === 'list')) overlay.restore(group.kind, group.id, back.request.place, back.request.place.spaceId);
    moves.push({ ...base, effect: 'restore', reason: 'changed_by_session', request: back.request });
  }
  return { moves, alreadyUndone };
}

export function withMovedNodes(children: ContainerChildren, moves: readonly PlannedMove[]): ContainerChildren {
  const back = new Map(moves.flatMap((move) => (move.request?.place ? [[move.id, move.request.place] as const] : [])));
  const folderOf = (place: NamedPlace) => (place.kind === 'folder' ? place.id : null);
  return {
    ...children,
    folders: children.folders.map((folder) => {
      const to = back.get(folder.id);
      return to === undefined ? folder : { ...folder, spaceId: to.spaceId, parentFolderId: folderOf(to) };
    }),
    lists: children.lists.map((list) => {
      const to = back.get(list.id);
      return to === undefined ? list : { ...list, spaceId: to.spaceId, folderId: folderOf(to) };
    }),
    docs: children.docs.map((doc) => {
      const to = back.get(doc.id);
      if (to === undefined) return doc;
      return { ...doc, spaceId: to.kind === 'space' ? to.id : null, folderId: to.kind === 'folder' ? to.id : null, listId: to.kind === 'list' ? to.id : null };
    }),
  };
}
