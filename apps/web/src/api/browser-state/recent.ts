import { STATUS_GROUPS, type CommandPaletteRecent, type Status } from '@physalis/ui';

import type { HierarchyIndex } from '../mappers/hierarchy';
import { parentPathText } from '../presenters/paths';

export const RECENT_LIMIT = 6;

export type RecentStorage = Pick<Storage, 'getItem' | 'setItem'>;

export type RecentStorageSource = () => RecentStorage;

export const browserStorage: RecentStorageSource = () => window.localStorage;

export type StoredRecent =
  | { kind: 'task'; ref: string; title: string; status: Status; location: string }
  | { kind: 'list'; id: string };

export function recentStorageKey(workspaceId: string): string {
  return `physalis:recent:${workspaceId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStatus(value: unknown): value is Status {
  return (
    isRecord(value) &&
    typeof value['id'] === 'string' &&
    typeof value['name'] === 'string' &&
    STATUS_GROUPS.some((group) => group === value['group'])
  );
}

function storedRecentOf(value: unknown): StoredRecent | null {
  if (!isRecord(value)) return null;
  if (value['kind'] === 'list') {
    const id = value['id'];
    return typeof id === 'string' && id !== '' ? { kind: 'list', id } : null;
  }
  if (value['kind'] !== 'task') return null;
  const { ref, title, status, location } = value;
  if (typeof ref !== 'string' || ref === '' || typeof title !== 'string' || typeof location !== 'string' || !isStatus(status)) return null;
  return { kind: 'task', ref, title, status: { id: status.id, name: status.name, group: status.group }, location };
}

function sameItem(a: StoredRecent, b: StoredRecent): boolean {
  if (a.kind === 'task' && b.kind === 'task') return a.ref === b.ref;
  return a.kind === 'list' && b.kind === 'list' && a.id === b.id;
}

function sameContent(a: StoredRecent, b: StoredRecent): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function readRecent(storage: RecentStorageSource, workspaceId: string): StoredRecent[] {
  try {
    const text = storage().getItem(recentStorageKey(workspaceId));
    if (text === null) return [];
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) return [];
    const items: StoredRecent[] = [];
    for (const raw of parsed) {
      const item = storedRecentOf(raw);
      if (item !== null && !items.some((other) => sameItem(other, item))) items.push(item);
    }
    return items.slice(0, RECENT_LIMIT);
  } catch {
    return [];
  }
}

function writeRecent(storage: RecentStorageSource, workspaceId: string, items: readonly StoredRecent[]): boolean {
  try {
    storage().setItem(recentStorageKey(workspaceId), JSON.stringify(items));
    return true;
  } catch {
    return false;
  }
}

export function pushRecent(storage: RecentStorageSource, workspaceId: string, item: StoredRecent): boolean {
  const current = readRecent(storage, workspaceId);
  const first = current[0];
  if (first !== undefined && sameItem(first, item) && sameContent(first, item)) return false;
  return writeRecent(storage, workspaceId, [item, ...current.filter((other) => !sameItem(other, item))].slice(0, RECENT_LIMIT));
}

export function forgetRecent(storage: RecentStorageSource, workspaceId: string, ref: string): boolean {
  const current = readRecent(storage, workspaceId);
  const kept = current.filter((item) => !(item.kind === 'task' && item.ref === ref));
  return kept.length === current.length ? false : writeRecent(storage, workspaceId, kept);
}

export function paletteRecentOf(items: readonly StoredRecent[], index: HierarchyIndex | null): CommandPaletteRecent[] {
  return items.flatMap((item): CommandPaletteRecent[] => {
    if (item.kind === 'task') return [{ kind: 'task', ref: item.ref, title: item.title, status: item.status, location: item.location }];
    const list = index?.get(item.id);
    if (list === undefined) return [];
    const location = parentPathText(list.path);
    return [{ kind: 'list', id: list.id, name: list.name, location }];
  });
}
