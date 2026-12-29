import { TRASH_RETENTION_DAYS } from '@physalis/contracts';
import type { TrashedTaskItem } from '@physalis/ui';

import type { DeleteResult, PurgeResult, RestoreFromTrashResult, TrashedRef } from '../../api/endpoints/trash';
import { actorOf, listOf, locationOf, toSummary } from './selectors/base';
import type { AppState, TaskRecord } from './engine/types';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface TrashedRecord {
  task: TaskRecord;
  deletedAt: string;
  deletedBy: string;
}

export interface TrashOutcome<T> {
  state: AppState;
  trashed: readonly TrashedRecord[];
  result: T;
}

function purgeAtOf(deletedAt: string): number {
  return Date.parse(deletedAt) + TRASH_RETENTION_DAYS * DAY_MS;
}

export function isExpired(entry: Pick<TrashedRecord, 'deletedAt'>, now: string): boolean {
  return Date.parse(now) >= purgeAtOf(entry.deletedAt);
}

export function daysLeftOf(entry: Pick<TrashedRecord, 'deletedAt'>, now: string): number {
  const left = Math.ceil((purgeAtOf(entry.deletedAt) - Date.parse(now)) / DAY_MS);
  return Math.min(TRASH_RETENTION_DAYS, Math.max(0, left));
}

function byId(a: { id: string }, b: { id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function refOf(task: TaskRecord): TrashedRef {
  return { id: task.id, ref: task.ref, revision: task.revision };
}

function withoutDependents(state: AppState, ids: ReadonlySet<string>): AppState {
  return {
    ...state,
    comments: state.comments.filter((comment) => !ids.has(comment.taskId)),
    checklists: state.checklists.filter((checklist) => !ids.has(checklist.taskId)),
    reminders: state.reminders.filter((reminder) => !ids.has(reminder.taskId)),
    attachments: state.attachments.filter((attachment) => !(attachment.owner.kind === 'task' && ids.has(attachment.owner.id))),
    links: state.links.filter((link) => !ids.has(link.fromId) && !ids.has(link.toId)),
  };
}

function dropped(state: AppState, trashed: readonly TrashedRecord[], ids: ReadonlySet<string>): { state: AppState; trashed: readonly TrashedRecord[] } {
  return { state: withoutDependents(state, ids), trashed: trashed.filter((entry) => !ids.has(entry.task.id)) };
}

export function sweepExpired(state: AppState, trashed: readonly TrashedRecord[]): { state: AppState; trashed: readonly TrashedRecord[] } {
  const expired = new Set(trashed.filter((entry) => isExpired(entry, state.now)).map((entry) => entry.task.id));
  if (expired.size === 0) return { state, trashed };
  for (const entry of trashed) if (entry.task.parentId !== null && expired.has(entry.task.parentId)) expired.add(entry.task.id);
  return dropped(state, trashed, expired);
}

export function deleteIn(state: AppState, trashed: readonly TrashedRecord[], taskId: string, expectedRevision: number): TrashOutcome<DeleteResult> {
  const task = state.tasks[taskId];
  if (task === undefined) return { state, trashed, result: { ok: false, reason: 'not-found' } };
  if (task.revision !== expectedRevision) return { state, trashed, result: { ok: false, reason: 'conflict' } };
  const moving = [task, ...Object.values(state.tasks).filter((item) => item.parentId === taskId)].map((item) => ({ ...item, revision: item.revision + 1 }));
  const gone = new Set(moving.map((item) => item.id));
  const remaining = Object.fromEntries(Object.entries(state.tasks).filter(([id]) => !gone.has(id)));
  const deletedBy = state.currentActorId;
  return {
    state: { ...state, tasks: remaining },
    trashed: [...trashed, ...moving.map((item) => ({ task: item, deletedAt: state.now, deletedBy }))],
    result: { ok: true, deletedAt: state.now, deleted: moving.map(refOf).sort(byId) },
  };
}

function liveEntry(state: AppState, trashed: readonly TrashedRecord[], taskId: string): TrashedRecord | undefined {
  return trashed.find((entry) => entry.task.id === taskId && !isExpired(entry, state.now));
}

function restoredStatusId(state: AppState, task: TaskRecord): string {
  const statuses = listOf(state, task.listId)?.statuses ?? [];
  if (statuses.some((status) => status.id === task.statusId)) return task.statusId;
  return (statuses.find((status) => status.group === 'not-started') ?? statuses[0])?.id ?? task.statusId;
}

export function restoreIn(state: AppState, trashed: readonly TrashedRecord[], taskId: string): TrashOutcome<RestoreFromTrashResult> {
  const swept = sweepExpired(state, trashed);
  const entry = liveEntry(swept.state, swept.trashed, taskId);
  if (entry === undefined) {
    const known = state.tasks[taskId] !== undefined || trashed.some((item) => item.task.id === taskId);
    return { state: swept.state, trashed: swept.trashed, result: known ? { ok: false, reason: 'not-in-trash' } : { ok: false, reason: 'not-found' } };
  }
  const parentId = entry.task.parentId;
  if (parentId !== null && swept.trashed.some((item) => item.task.id === parentId)) {
    return { state: swept.state, trashed: swept.trashed, result: { ok: false, reason: 'parent-in-trash' } };
  }
  if (listOf(swept.state, entry.task.listId) === undefined) {
    return { state: swept.state, trashed: swept.trashed, result: { ok: false, reason: 'list-gone' } };
  }
  const coming = swept.trashed.filter((item) => item.task.id === taskId || (item.task.parentId === taskId && item.deletedAt === entry.deletedAt));
  const restored = coming.map((item) => ({ ...item.task, statusId: restoredStatusId(swept.state, item.task), revision: item.task.revision + 1 }));
  const back = new Set(restored.map((item) => item.id));
  return {
    state: { ...swept.state, tasks: { ...swept.state.tasks, ...Object.fromEntries(restored.map((item) => [item.id, item])) } },
    trashed: swept.trashed.filter((item) => !back.has(item.task.id)),
    result: { ok: true, restored: restored.map(refOf).sort(byId) },
  };
}

export function purgeIn(state: AppState, trashed: readonly TrashedRecord[], taskId: string): TrashOutcome<PurgeResult> {
  const swept = sweepExpired(state, trashed);
  const entry = liveEntry(swept.state, swept.trashed, taskId);
  if (entry === undefined) {
    const known = state.tasks[taskId] !== undefined || trashed.some((item) => item.task.id === taskId);
    return { state: swept.state, trashed: swept.trashed, result: known ? { ok: false, reason: 'not-in-trash' } : { ok: false, reason: 'not-found' } };
  }
  const going = swept.trashed.filter((item) => item.task.id === taskId || item.task.parentId === taskId).map((item) => item.task);
  const ids = new Set(going.map((task) => task.id));
  const next = dropped(swept.state, swept.trashed, ids);
  return { ...next, result: { ok: true, purged: going.map((task) => ({ id: task.id, ref: task.ref })).sort(byId) } };
}

export function trashItemsOf(state: AppState, trashed: readonly TrashedRecord[]): TrashedTaskItem[] {
  const live = trashed.filter((entry) => !isExpired(entry, state.now));
  const withParent = (entry: TrashedRecord) =>
    entry.task.parentId !== null && live.some((other) => other.task.id === entry.task.parentId && other.deletedAt === entry.deletedAt);
  return live
    .filter((entry) => !withParent(entry))
    .map((entry) => {
      const subtaskCount = live.filter((other) => other.task.parentId === entry.task.id && other.deletedAt === entry.deletedAt).length;
      return {
        entry,
        item: {
          kind: 'task',
          located: {
            task: { ...toSummary(state, entry.task), subtasks: { total: subtaskCount, closed: 0 } },
            location: locationOf(state, entry.task.listId),
            statuses: listOf(state, entry.task.listId)?.statuses ?? [],
          },
          deletedAt: entry.deletedAt,
          deletedBy: actorOf(state, entry.deletedBy),
          daysLeft: daysLeftOf(entry, state.now),
          subtaskCount,
        } satisfies TrashedTaskItem,
      };
    })
    .sort((a, b) => (a.entry.deletedAt < b.entry.deletedAt ? 1 : a.entry.deletedAt > b.entry.deletedAt ? -1 : b.entry.task.ref.localeCompare(a.entry.task.ref)))
    .map(({ item }) => item);
}
