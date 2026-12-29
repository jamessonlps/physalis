import { findStatusTemplate, STATUS_NAME_MAX, STATUSES_PER_LIST_MAX } from '@physalis/contracts';
import {
  normalizeStatusName,
  previewReplacement,
  REQUIRED_STATUS_GROUPS,
  STATUS_GROUPS,
  type CategoryColor,
  type ListStatusItem,
  type Status,
  type StatusChanges,
  type StatusDraft,
  type StatusGroup,
  type StatusPlace,
  type StatusReplaceSource,
} from '@physalis/ui';

import { STATUS_ERROR_MESSAGES, STATUS_ORDER_CONFLICT_MESSAGE, STATUS_NOT_FOUND_MESSAGE, type StatusErrorCode } from '../../api/presenters/statuses';
import * as store from './engine/store';
import type { AppState, ListRecord } from './engine/types';

export type StatusSimCode = StatusErrorCode | 'order' | 'not-found' | 'invalid-name';

export type StatusSimResult<T = undefined> = { ok: true; state: AppState; value: T } | { ok: false; code: StatusSimCode };

const fail = (code: StatusSimCode): { ok: false; code: StatusSimCode } => ({ ok: false, code });

export function statusSimMessage(code: StatusSimCode): string {
  if (code === 'order') return STATUS_ORDER_CONFLICT_MESSAGE;
  if (code === 'not-found') return STATUS_NOT_FOUND_MESSAGE;
  if (code === 'invalid-name') return `Use 1 to ${String(STATUS_NAME_MAX)} characters.`;
  return STATUS_ERROR_MESSAGES[code];
}

const nameKey = (name: string) => normalizeStatusName(name).toLowerCase();

function listIn(state: AppState, listId: string): ListRecord | undefined {
  return state.lists.find((list) => list.id === listId);
}

function inGroupOrder(statuses: readonly Status[]): Status[] {
  return STATUS_GROUPS.flatMap((group) => statuses.filter((status) => status.group === group));
}

function withStatuses(state: AppState, listId: string, statuses: readonly Status[], extra: Partial<AppState> = {}): AppState {
  return { ...state, ...extra, lists: state.lists.map((list) => (list.id === listId ? { ...list, statuses: inGroupOrder(statuses) } : list)) };
}

export function statusUsage(state: AppState, listId: string): ListStatusItem[] {
  const list = listIn(state, listId);
  if (!list) return [];
  const tasks = Object.values(state.tasks).filter((task) => task.listId === listId);
  return list.statuses.map((status) => ({
    id: status.id,
    name: status.name,
    color: status.color ?? 'gray',
    group: status.group,
    taskCount: tasks.filter((task) => task.statusId === status.id && !task.archived).length,
    archivedCount: tasks.filter((task) => task.statusId === status.id && task.archived).length,
  }));
}

function groupCount(statuses: readonly Status[], group: StatusGroup): number {
  return statuses.filter((status) => status.group === group).length;
}

function isLastRequired(statuses: readonly Status[], status: Status): boolean {
  return REQUIRED_STATUS_GROUPS.includes(status.group) && groupCount(statuses, status.group) === 1;
}

export function createStatus(state: AppState, listId: string, input: { name: string; color: CategoryColor; group: StatusGroup }): StatusSimResult<Status> {
  const list = listIn(state, listId);
  if (!list) return fail('not-found');
  const name = normalizeStatusName(input.name);
  if (name === '' || name.length > STATUS_NAME_MAX) return fail('invalid-name');
  if (list.statuses.length >= STATUSES_PER_LIST_MAX) return fail('status_limit');
  if (list.statuses.some((status) => nameKey(status.name) === nameKey(name))) return fail('name_taken');
  const created: Status = { id: `${listId}:s${String(state.nextId)}`, name, group: input.group, color: input.color };
  return { ok: true, state: withStatuses(state, listId, [...list.statuses, created], { nextId: state.nextId + 1 }), value: created };
}

export function updateStatus(state: AppState, listId: string, statusId: string, changes: StatusChanges): StatusSimResult<Status> {
  const list = listIn(state, listId);
  const current = list?.statuses.find((status) => status.id === statusId);
  if (!list || !current) return fail('not-found');
  if (changes.name === undefined && changes.color === undefined && changes.group === undefined) return fail('empty_changes');
  const name = changes.name === undefined ? current.name : normalizeStatusName(changes.name);
  if (name === '' || name.length > STATUS_NAME_MAX) return fail('invalid-name');
  if (list.statuses.some((status) => status.id !== statusId && nameKey(status.name) === nameKey(name))) return fail('name_taken');
  const group = changes.group ?? current.group;
  if (group !== current.group && isLastRequired(list.statuses, current)) return fail('last_in_group');
  const updated: Status = { ...current, name, group, color: changes.color ?? current.color ?? 'gray' };
  const others = list.statuses.filter((status) => status.id !== statusId);
  const next = group === current.group ? list.statuses.map((status) => (status.id === statusId ? updated : status)) : [...others, updated];
  return { ok: true, state: withStatuses(state, listId, next), value: updated };
}

export function reorderStatus(state: AppState, listId: string, statusId: string, place: StatusPlace): StatusSimResult<Status> {
  const list = listIn(state, listId);
  const current = list?.statuses.find((status) => status.id === statusId);
  if (!list || !current) return fail('not-found');
  const group = list.statuses.filter((status) => status.group === current.group);
  const others = group.filter((status) => status.id !== statusId);
  const before = place.beforeStatusId === null ? null : others.findIndex((status) => status.id === place.beforeStatusId);
  const after = place.afterStatusId === null ? null : others.findIndex((status) => status.id === place.afterStatusId);
  if (before === -1 || after === -1) return fail('order');
  if (before !== null && after !== null && after !== before + 1) return fail('order');
  const at = before !== null ? before + 1 : after !== null ? after : others.length;
  const ordered = [...others.slice(0, at), current, ...others.slice(at)];
  const rest = list.statuses.filter((status) => status.group !== current.group);
  return { ok: true, state: withStatuses(state, listId, [...rest, ...ordered]), value: current };
}

function moveTasks(state: AppState, listId: string, from: ReadonlySet<string>, targetOf: (statusId: string) => string): { state: AppState; moved: number } {
  let current = state;
  let moved = 0;
  for (const task of Object.values(state.tasks)) {
    if (task.listId !== listId || !from.has(task.statusId)) continue;
    const to = targetOf(task.statusId);
    current = {
      ...current,
      tasks: { ...current.tasks, [task.id]: { ...task, statusId: to, revision: task.revision + 1, updatedBy: current.currentActorId, updatedAt: current.now } },
    };
    current = store.appendActivity(current, {
      taskId: task.id,
      actorId: current.currentActorId,
      at: current.now,
      kind: 'updated',
      changes: [{ field: 'statusId', before: task.statusId, after: to }],
      sessionId: null,
      relatedTaskId: null,
    });
    moved += 1;
  }
  return { state: current, moved };
}

export function deleteStatus(state: AppState, listId: string, statusId: string, targetStatusId: string | null): StatusSimResult<{ movedCount: number }> {
  const list = listIn(state, listId);
  const current = list?.statuses.find((status) => status.id === statusId);
  if (!list || !current) return fail('not-found');
  if (isLastRequired(list.statuses, current)) return fail('last_in_group');
  const usage = statusUsage(state, listId).find((item) => item.id === statusId);
  const used = (usage?.taskCount ?? 0) + (usage?.archivedCount ?? 0) > 0;
  if (targetStatusId === statusId) return fail('destination_is_source');
  if (targetStatusId !== null && !list.statuses.some((status) => status.id === targetStatusId)) {
    return fail(state.lists.some((other) => other.statuses.some((status) => status.id === targetStatusId)) ? 'status_outside_list' : 'not-found');
  }
  if (used && targetStatusId === null) return fail('destination_required');
  const moved = targetStatusId === null ? { state, moved: 0 } : moveTasks(state, listId, new Set([statusId]), () => targetStatusId);
  return {
    ok: true,
    state: withStatuses(
      moved.state,
      listId,
      list.statuses.filter((status) => status.id !== statusId),
    ),
    value: { movedCount: moved.moved },
  };
}

function draftsOf(state: AppState, listId: string, source: StatusReplaceSource): StatusDraft[] | StatusSimCode {
  if (source.kind === 'template') {
    const template = findStatusTemplate(source.templateId);
    if (!template) return 'unknown_template';
    return template.statuses.map((status) => ({ name: status.name, color: status.color, group: status.group === 'not_started' ? 'not-started' : status.group }));
  }
  if (source.listId === listId) return 'same_list';
  const other = listIn(state, source.listId);
  if (!other) return 'not-found';
  return other.statuses.map((status) => ({ name: status.name, color: status.color ?? 'gray', group: status.group }));
}

export function replaceStatuses(state: AppState, listId: string, source: StatusReplaceSource): StatusSimResult<{ movedCount: number }> {
  const list = listIn(state, listId);
  if (!list) return fail('not-found');
  const drafts = draftsOf(state, listId, source);
  if (typeof drafts === 'string') return fail(drafts);
  const preview = previewReplacement(statusUsage(state, listId), drafts);
  if (!preview.ok) return fail(REQUIRED_STATUS_GROUPS.includes(preview.group) && !drafts.some((draft) => draft.group === preview.group) ? 'last_in_group' : 'status_mapping');
  let nextId = state.nextId;
  const next: Status[] = drafts.map((draft) => {
    const kept = list.statuses.find((status) => status.group === draft.group && nameKey(status.name) === nameKey(draft.name));
    if (kept) return { id: kept.id, name: draft.name, group: draft.group, color: draft.color };
    const id = `${listId}:s${String(nextId)}`;
    nextId += 1;
    return { id, name: draft.name, group: draft.group, color: draft.color };
  });
  const removed = new Set(list.statuses.filter((status) => !next.some((candidate) => candidate.id === status.id)).map((status) => status.id));
  const firstOfGroup = (statusId: string): string => {
    const group = list.statuses.find((status) => status.id === statusId)?.group;
    return next.find((status) => status.group === group)?.id ?? statusId;
  };
  const moved = moveTasks(state, listId, removed, firstOfGroup);
  return { ok: true, state: withStatuses(moved.state, listId, next, { nextId }), value: { movedCount: moved.moved } };
}

export function applyStatusWrite(operation: (state: AppState) => StatusSimResult<unknown>): string | null {
  let message: string | null = null;
  store.mutate((current) => {
    const result = operation(current);
    if (result.ok) return result.state;
    message = statusSimMessage(result.code);
    return current;
  });
  return message;
}
