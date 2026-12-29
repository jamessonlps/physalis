import { m } from '@physalis/i18n';

import type { FolderNode, HierarchyMoveKind, HierarchyMoveRequest, HierarchyMoveTarget, HierarchyPolicyChange, HierarchyTarget, SpaceNode } from '#lib/model/hierarchy';
import { FOLDER_TREE_MAX_DEPTH } from '#lib/folder-tree';

export interface MoveSubject {
  kind: HierarchyMoveKind;
  id: string;
}

export type DropZone = 'before' | 'inside' | 'after';

export const MOVE_REFUSAL = {
  self: m.shell.moveRefusalSelf,
  descendant: m.shell.moveRefusalDescendant,
  tooDeep: m.shell.moveRefusalTooDeep({ max: FOLDER_TREE_MAX_DEPTH }),
  here: m.shell.moveRefusalHere,
  folderInList: m.shell.moveRefusalFolderInList,
  listInList: m.shell.moveRefusalListInList,
  spaceInside: m.shell.moveRefusalSpaceInside,
  otherKind: m.shell.moveRefusalOtherKind,
  policyUnknown: m.shell.moveRefusalPolicyUnknown,
  policyFailed: m.shell.moveRefusalPolicyFailed,
} as const;

export const MOVE_MENU_LABEL = { moveTo: m.shell.moveTo, up: m.shell.moveUp, down: m.shell.moveDown } as const;

export interface NodePlace {
  spaceId: string;
  parent: HierarchyTarget | null;
  siblings: string[];
  level: number;
}

interface Container {
  target: HierarchyTarget;
  spaceId: string;
  level: number;
  folders: readonly FolderNode[];
  lists: readonly { id: string; docs?: readonly { id: string }[] }[];
  docs: readonly { id: string }[];
}

const EMPTY: Container = { target: { kind: 'space', id: '' }, spaceId: '', level: 0, folders: [], lists: [], docs: [] };

function containersOf(spaces: readonly SpaceNode[]): Container[] {
  const out: Container[] = [];
  const listContainer = (list: { id: string; docs?: readonly { id: string }[] }, spaceId: string, level: number): Container => ({
    target: { kind: 'list', id: list.id },
    spaceId,
    level,
    folders: [],
    lists: [],
    docs: list.docs ?? [],
  });
  const walk = (folders: readonly FolderNode[], spaceId: string, level: number) => {
    for (const folder of folders) {
      out.push({ target: { kind: 'folder', id: folder.id }, spaceId, level, folders: folder.folders ?? [], lists: folder.lists, docs: folder.docs ?? [] });
      walk(folder.folders ?? [], spaceId, level + 1);
      for (const list of folder.lists) out.push(listContainer(list, spaceId, level));
    }
  };
  for (const space of spaces) {
    out.push({ target: { kind: 'space', id: space.id }, spaceId: space.id, level: 0, folders: space.folders, lists: space.lists, docs: space.docs ?? [] });
    walk(space.folders, space.id, 1);
    for (const list of space.lists) out.push(listContainer(list, space.id, 0));
  }
  return out;
}

function containerOf(spaces: readonly SpaceNode[], target: HierarchyTarget): Container | null {
  return containersOf(spaces).find((entry) => entry.target.kind === target.kind && entry.target.id === target.id) ?? null;
}

function childrenOf(container: Container, kind: HierarchyMoveKind): string[] {
  if (kind === 'folder') return container.folders.map((folder) => folder.id);
  if (kind === 'list') return container.lists.map((list) => list.id);
  if (kind === 'doc') return container.docs.map((doc) => doc.id);
  return [];
}

export function placeOf(spaces: readonly SpaceNode[], subject: MoveSubject): NodePlace | null {
  if (subject.kind === 'space') {
    return spaces.some((space) => space.id === subject.id) ? { spaceId: subject.id, parent: null, siblings: spaces.map((space) => space.id), level: 0 } : null;
  }
  for (const container of containersOf(spaces)) {
    const siblings = childrenOf(container, subject.kind);
    if (siblings.includes(subject.id)) {
      return { spaceId: container.spaceId, parent: container.target, siblings, level: subject.kind === 'folder' ? container.level + 1 : 0 };
    }
  }
  return null;
}

function findFolder(folders: readonly FolderNode[], id: string): FolderNode | null {
  for (const folder of folders) {
    if (folder.id === id) return folder;
    const inside = findFolder(folder.folders ?? [], id);
    if (inside !== null) return inside;
  }
  return null;
}

export function folderHeight(folder: FolderNode): number {
  return 1 + Math.max(0, ...(folder.folders ?? []).map(folderHeight));
}

function holds(folder: FolderNode, targetFolderId: string): boolean {
  return folder.id === targetFolderId || (folder.folders ?? []).some((child) => holds(child, targetFolderId));
}

function sameTarget(a: HierarchyTarget | null, b: HierarchyTarget | null): boolean {
  return a !== null && b !== null && a.kind === b.kind && a.id === b.id;
}

export function canMoveInto(spaces: readonly SpaceNode[], subject: MoveSubject, target: HierarchyTarget, allowSame = false): string | null {
  if (subject.kind === 'space') return MOVE_REFUSAL.spaceInside;
  if (target.kind === 'list' && subject.kind === 'folder') return MOVE_REFUSAL.folderInList;
  if (target.kind === 'list' && subject.kind === 'list') return MOVE_REFUSAL.listInList;
  const place = placeOf(spaces, subject);
  const destination = containerOf(spaces, target);
  if (place === null || destination === null) return null;
  if (subject.kind === 'folder') {
    const folder = spaces.map((space) => findFolder(space.folders, subject.id)).find((found) => found !== null) ?? null;
    if (folder !== null && target.kind === 'folder') {
      if (target.id === folder.id) return MOVE_REFUSAL.self;
      if (holds(folder, target.id)) return MOVE_REFUSAL.descendant;
    }
    if (folder !== null && destination.level + folderHeight(folder) > FOLDER_TREE_MAX_DEPTH) return MOVE_REFUSAL.tooDeep;
  }
  if (!allowSame && sameTarget(place.parent, target)) return MOVE_REFUSAL.here;
  return null;
}

export function endOfGroup(spaces: readonly SpaceNode[], subject: MoveSubject, parent: HierarchyTarget | null): HierarchyMoveTarget {
  const siblings = parent === null ? spaces.map((space) => space.id) : childrenOf(containerOf(spaces, parent) ?? EMPTY, subject.kind);
  const rest = siblings.filter((id) => id !== subject.id);
  return { parent, beforeId: rest.at(-1) ?? null, afterId: null };
}

export type DropOutcome = { kind: 'move'; target: HierarchyMoveTarget } | { kind: 'refused'; reason: string } | { kind: 'unchanged' };

function isUnchanged(place: NodePlace, target: HierarchyMoveTarget, subjectId: string): boolean {
  if (place.parent === null ? target.parent !== null : !sameTarget(place.parent, target.parent)) return false;
  const index = place.siblings.indexOf(subjectId);
  return (place.siblings[index - 1] ?? null) === target.beforeId && (place.siblings[index + 1] ?? null) === target.afterId;
}

export function resolveDrop(spaces: readonly SpaceNode[], subject: MoveSubject, over: MoveSubject, zone: DropZone): DropOutcome {
  const place = placeOf(spaces, subject);
  if (place === null) return { kind: 'unchanged' };
  if (zone === 'inside') {
    if (subject.kind === 'space') return { kind: 'refused', reason: MOVE_REFUSAL.spaceInside };
    if (over.kind === 'doc') return { kind: 'refused', reason: MOVE_REFUSAL.otherKind };
    const target: HierarchyTarget = { kind: over.kind, id: over.id };
    const reason = canMoveInto(spaces, subject, target, true);
    if (reason !== null) return { kind: 'refused', reason };
    const end = endOfGroup(spaces, subject, target);
    return isUnchanged(place, end, subject.id) ? { kind: 'unchanged' } : { kind: 'move', target: end };
  }
  if (over.kind !== subject.kind) return { kind: 'refused', reason: MOVE_REFUSAL.otherKind };
  if (over.id === subject.id) return { kind: 'unchanged' };
  const overPlace = placeOf(spaces, over);
  if (overPlace === null) return { kind: 'unchanged' };
  if (overPlace.parent !== null) {
    const reason = canMoveInto(spaces, subject, overPlace.parent, true);
    if (reason !== null) return { kind: 'refused', reason };
  }
  const rest = overPlace.siblings.filter((id) => id !== subject.id);
  const at = rest.indexOf(over.id);
  const target: HierarchyMoveTarget =
    zone === 'before'
      ? { parent: overPlace.parent, beforeId: rest[at - 1] ?? null, afterId: over.id }
      : { parent: overPlace.parent, beforeId: over.id, afterId: rest[at + 1] ?? null };
  return isUnchanged(place, target, subject.id) ? { kind: 'unchanged' } : { kind: 'move', target };
}

export function siblingStep(spaces: readonly SpaceNode[], subject: MoveSubject, direction: 'up' | 'down'): HierarchyMoveTarget | null {
  const place = placeOf(spaces, subject);
  if (place === null) return null;
  const { siblings, parent } = place;
  const index = siblings.indexOf(subject.id);
  if (direction === 'up') {
    if (index === 0) return null;
    return { parent, beforeId: siblings[index - 2] ?? null, afterId: siblings[index - 1] ?? null };
  }
  if (index === siblings.length - 1) return null;
  return { parent, beforeId: siblings[index + 1] ?? null, afterId: siblings[index + 2] ?? null };
}

export function spaceOfTarget(spaces: readonly SpaceNode[], target: HierarchyTarget | null): string | null {
  if (target === null) return null;
  return containerOf(spaces, target)?.spaceId ?? null;
}

export const POLICY_UNKNOWN = 'unknown' as const;

export const POLICY_FAILED = 'failed' as const;

export type LocalOnlyPolicy = ReadonlySet<string> | null | typeof POLICY_FAILED;

export function policyChange(
  fromSpaceId: string,
  toSpaceId: string | null,
  localOnly: LocalOnlyPolicy,
): HierarchyPolicyChange | null | typeof POLICY_UNKNOWN | typeof POLICY_FAILED {
  if (toSpaceId === null || toSpaceId === fromSpaceId) return null;
  if (localOnly === null) return POLICY_UNKNOWN;
  if (localOnly === POLICY_FAILED) return POLICY_FAILED;
  const fromLocalOnly = localOnly.has(fromSpaceId);
  const toLocalOnly = localOnly.has(toSpaceId);
  return fromLocalOnly === toLocalOnly ? null : { fromLocalOnly, toLocalOnly };
}

export type MoveDecision =
  | { kind: 'send'; request: HierarchyMoveRequest }
  | { kind: 'confirm'; request: HierarchyMoveRequest; change: HierarchyPolicyChange }
  | { kind: 'refused'; reason: string };

function unknownPolicyRefusal(change: HierarchyPolicyChange | null | typeof POLICY_UNKNOWN | typeof POLICY_FAILED): string | null {
  if (change === POLICY_UNKNOWN) return MOVE_REFUSAL.policyUnknown;
  if (change === POLICY_FAILED) return MOVE_REFUSAL.policyFailed;
  return null;
}

export function moveDecision(spaces: readonly SpaceNode[], subject: MoveSubject, target: HierarchyMoveTarget, localOnly: LocalOnlyPolicy): MoveDecision | null {
  const place = placeOf(spaces, subject);
  if (place === null) return null;
  const change = target.parent === null ? null : policyChange(place.spaceId, spaceOfTarget(spaces, target.parent), localOnly);
  if (change === POLICY_UNKNOWN || change === POLICY_FAILED) return { kind: 'refused', reason: change === POLICY_UNKNOWN ? MOVE_REFUSAL.policyUnknown : MOVE_REFUSAL.policyFailed };
  const request: HierarchyMoveRequest = { kind: subject.kind, id: subject.id, ...target, policyChange: change };
  return change === null ? { kind: 'send', request } : { kind: 'confirm', request, change };
}

export function moveTargetRefusal(spaces: readonly SpaceNode[], subject: MoveSubject, target: HierarchyTarget, localOnly: LocalOnlyPolicy): string | null {
  const reason = canMoveInto(spaces, subject, target);
  if (reason !== null) return reason;
  const place = placeOf(spaces, subject);
  if (place === null) return null;
  return unknownPolicyRefusal(policyChange(place.spaceId, spaceOfTarget(spaces, target), localOnly));
}

export function dropOutcome(spaces: readonly SpaceNode[], subject: MoveSubject, over: MoveSubject, zone: DropZone, localOnly: LocalOnlyPolicy): DropOutcome {
  const outcome = resolveDrop(spaces, subject, over, zone);
  if (outcome.kind !== 'move') return outcome;
  const decision = moveDecision(spaces, subject, outcome.target, localOnly);
  return decision?.kind === 'refused' ? { kind: 'refused', reason: decision.reason } : outcome;
}

function takes(container: HierarchyMoveKind, child: HierarchyMoveKind): boolean {
  if (container === 'space' || container === 'folder') return child !== 'space';
  return container === 'list' && child === 'doc';
}

export function dropZone(rect: { top: number; height: number }, y: number | null, over: HierarchyMoveKind, subject: HierarchyMoveKind): DropZone {
  const ratio = y === null || rect.height <= 0 ? 0.5 : (y - rect.top) / rect.height;
  if (takes(over, subject)) {
    if (over !== subject) return 'inside';
    if (ratio < 0.25) return 'before';
    return ratio > 0.75 ? 'after' : 'inside';
  }
  return ratio < 0.5 ? 'before' : 'after';
}

export function moveMenuOf(spaces: readonly SpaceNode[], subject: MoveSubject): { moveTo: boolean; up: HierarchyMoveTarget | null; down: HierarchyMoveTarget | null } {
  return { moveTo: subject.kind !== 'space', up: siblingStep(spaces, subject, 'up'), down: siblingStep(spaces, subject, 'down') };
}

export const DRAG_INSTRUCTIONS = m.shell.dragInstructions;

const OVER_TEXT = { before: m.shell.dragOverBefore, inside: m.shell.dragOverInside, after: m.shell.dragOverAfter } as const;
const END_TEXT = { before: m.shell.dragEndBefore, inside: m.shell.dragEndInside, after: m.shell.dragEndAfter } as const;

export const DRAG_ANNOUNCEMENT = {
  start: (name: string) => m.shell.dragStart({ name }),
  over: (name: string, overName: string | null, zone: DropZone, outcome: DropOutcome) => {
    if (overName === null) return m.shell.dragOutside({ name });
    if (outcome.kind === 'refused') return m.shell.dragRefused({ name, over: overName, reason: outcome.reason });
    if (outcome.kind === 'unchanged') return m.shell.dragStays({ name });
    return OVER_TEXT[zone]({ name, over: overName });
  },
  end: (name: string, overName: string | null, zone: DropZone, outcome: DropOutcome) => {
    if (overName === null || outcome.kind === 'unchanged') return m.shell.dragStayed({ name });
    if (outcome.kind === 'refused') return m.shell.dragNotMoved({ name, reason: outcome.reason });
    return END_TEXT[zone]({ name, over: overName });
  },
  cancel: (name: string) => m.shell.dragCancelled({ name }),
} as const;

export function policyConfirmation(change: HierarchyPolicyChange): { title: string; description: string; confirmLabel: string } {
  return change.toLocalOnly
    ? {
        title: m.shell.toLocalOnlyTitle,
        description: m.shell.toLocalOnlyDescription,
        confirmLabel: m.shell.moveAnyway,
      }
    : {
        title: m.shell.toCloudTitle,
        description: m.shell.toCloudDescription,
        confirmLabel: m.shell.moveAnyway,
      };
}

export function localOnlyPolicyOf(ids: readonly string[] | null | undefined, failed: boolean): LocalOnlyPolicy {
  if (failed) return POLICY_FAILED;
  return ids === null ? null : new Set(ids ?? []);
}
