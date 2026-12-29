import { m } from '@physalis/i18n';
import { STATUS_GROUPS, STATUS_GROUP_LABEL, type CategoryColor, type StatusGroup } from '#lib/domain';
import { formatInteger } from '#lib/format';

export function pluralInteger(count: number, singular: string, pluralForm: string): string {
  return `${formatInteger(count)} ${count === 1 ? singular : pluralForm}`;
}

export const STATUS_NAME_MAX = 50;
export const STATUSES_PER_LIST_MAX = 30;

export const REQUIRED_STATUS_GROUPS: readonly StatusGroup[] = ['not-started', 'closed'];

export const STATUS_GROUP_DEFAULT_COLOR: Record<StatusGroup, CategoryColor> = {
  'not-started': 'gray',
  active: 'blue',
  closed: 'green',
};

export interface ListStatusItem {
  id: string;
  name: string;
  color: CategoryColor;
  group: StatusGroup;
  taskCount: number;
  archivedCount: number;
}

export interface StatusDraft {
  name: string;
  color: CategoryColor;
  group: StatusGroup;
}

export interface StatusTemplate {
  id: string;
  name: string;
  statuses: StatusDraft[];
}

export type StatusReplaceSource = { kind: 'template'; templateId: string } | { kind: 'list'; listId: string };

export interface StatusChanges {
  name?: string;
  color?: CategoryColor;
  group?: StatusGroup;
}

export interface StatusPlace {
  beforeStatusId: string | null;
  afterStatusId: string | null;
}

export interface StatusListOption {
  id: string;
  name: string;
  path: string;
  statuses: StatusDraft[];
}

export interface StatusEditorOptions {
  statuses: ListStatusItem[];
  templates: StatusTemplate[];
  lists: StatusListOption[];
  busy?: boolean;
  error?: string | null;
  onCreate: (input: { name: string; color: CategoryColor; group: StatusGroup }) => void;
  onUpdate: (id: string, changes: StatusChanges) => void;
  onReorder: (id: string, place: StatusPlace) => void;
  onDelete: (id: string, targetStatusId: string | null) => void;
  onReplace: (source: StatusReplaceSource) => void;
}

export function normalizeStatusName(name: string): string {
  return name.trim().normalize('NFC');
}

function nameKey(name: string): string {
  return normalizeStatusName(name).toLowerCase();
}

export function statusNameError(name: string, statuses: readonly { id: string; name: string }[], ignoreId?: string): string | null {
  const clean = normalizeStatusName(name);
  if (clean === '') return m.organize.statusNeedsName;
  if (clean.length > STATUS_NAME_MAX) return m.organize.nameTooLong({ max: STATUS_NAME_MAX });
  const key = nameKey(clean);
  if (statuses.some((status) => status.id !== ignoreId && nameKey(status.name) === key)) return m.organize.statusNameTaken;
  return null;
}

export function statusLimitReached(statuses: readonly unknown[]): boolean {
  return statuses.length >= STATUSES_PER_LIST_MAX;
}

export const STATUS_LIMIT_MESSAGE = m.organize.statusLimit({ max: STATUSES_PER_LIST_MAX });

export function statusesOfGroup(statuses: readonly ListStatusItem[], group: StatusGroup): ListStatusItem[] {
  return statuses.filter((status) => status.group === group);
}

export function orderedStatuses(statuses: readonly ListStatusItem[]): ListStatusItem[] {
  return STATUS_GROUPS.flatMap((group) => statusesOfGroup(statuses, group));
}

export function lastInGroupReason(statuses: readonly ListStatusItem[], id: string): string | null {
  const status = statuses.find((item) => item.id === id);
  if (!status || !REQUIRED_STATUS_GROUPS.includes(status.group)) return null;
  if (statusesOfGroup(statuses, status.group).length > 1) return null;
  return m.organize.lastInGroup({ group: STATUS_GROUP_LABEL[status.group] });
}

export function statusTaskTotal(status: Pick<ListStatusItem, 'taskCount' | 'archivedCount'>): number {
  return status.taskCount + status.archivedCount;
}

export function needsDestination(status: Pick<ListStatusItem, 'taskCount' | 'archivedCount'>): boolean {
  return statusTaskTotal(status) > 0;
}

export function statusUsageLabel(status: Pick<ListStatusItem, 'taskCount' | 'archivedCount'>): string {
  return m.organize.usage({ open: status.taskCount, archived: status.archivedCount });
}

export function suggestDestination(statuses: readonly ListStatusItem[], id: string): string | null {
  const source = statuses.find((item) => item.id === id);
  const others = orderedStatuses(statuses).filter((item) => item.id !== id);
  const sameGroup = others.find((item) => item.group === source?.group);
  const notStarted = others.find((item) => item.group === 'not-started');
  return (sameGroup ?? notStarted ?? others[0])?.id ?? null;
}

export function destinationGroups(statuses: readonly ListStatusItem[], id: string): { group: StatusGroup; items: ListStatusItem[] }[] {
  return STATUS_GROUPS.map((group) => ({ group, items: statusesOfGroup(statuses, group).filter((item) => item.id !== id) })).filter(
    (entry) => entry.items.length > 0,
  );
}

export function statusPlaceAt(groupIds: readonly string[], id: string, toIndex: number): StatusPlace | null {
  const from = groupIds.indexOf(id);
  if (from < 0 || toIndex < 0 || toIndex >= groupIds.length || toIndex === from) return null;
  const next = groupIds.filter((item) => item !== id);
  next.splice(toIndex, 0, id);
  return { beforeStatusId: next[toIndex - 1] ?? null, afterStatusId: next[toIndex + 1] ?? null };
}

export function statusStepPlace(statuses: readonly ListStatusItem[], id: string, step: -1 | 1): StatusPlace | null {
  const status = statuses.find((item) => item.id === id);
  if (!status) return null;
  const ids = statusesOfGroup(statuses, status.group).map((item) => item.id);
  return statusPlaceAt(ids, id, ids.indexOf(id) + step);
}

export interface ReplacementMove {
  from: ListStatusItem;
  to: StatusDraft;
  taskCount: number;
  archivedCount: number;
}

export type ReplacementPreview =
  | {
      ok: true;
      kept: ListStatusItem[];
      removed: ListStatusItem[];
      moves: ReplacementMove[];
      movedCount: number;
    }
  | { ok: false; group: StatusGroup; reason: string };

export function previewReplacement(current: readonly ListStatusItem[], next: readonly StatusDraft[]): ReplacementPreview {
  for (const group of REQUIRED_STATUS_GROUPS) {
    if (!next.some((draft) => draft.group === group)) {
      return { ok: false, group, reason: m.organize.setHasNoStatusIn({ group: STATUS_GROUP_LABEL[group] }) };
    }
  }
  const keeps = (status: ListStatusItem) => next.some((draft) => draft.group === status.group && nameKey(draft.name) === nameKey(status.name));
  const kept = orderedStatuses(current).filter(keeps);
  const removed = orderedStatuses(current).filter((status) => !keeps(status));
  const moves: ReplacementMove[] = [];
  for (const status of removed) {
    if (!needsDestination(status)) continue;
    const to = next.find((draft) => draft.group === status.group);
    if (!to) {
      const total = statusTaskTotal(status);
      return {
        ok: false,
        group: status.group,
        reason: m.organize.tasksNeedStatus({ count: total, status: status.name, group: STATUS_GROUP_LABEL[status.group] }),
      };
    }
    moves.push({ from: status, to, taskCount: status.taskCount, archivedCount: status.archivedCount });
  }
  return { ok: true, kept, removed, moves, movedCount: moves.reduce((sum, move) => sum + move.taskCount + move.archivedCount, 0) };
}

export function describeReplacementMove(move: ReplacementMove): string {
  return m.organize.replacementMove({ open: move.taskCount, archived: move.archivedCount, from: move.from.name, to: move.to.name });
}
