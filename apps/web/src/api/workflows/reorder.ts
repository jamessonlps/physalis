import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import {
  ReorderTaskResponse,
  type ListTasksOutput,
  type TaskSummary as ApiTaskSummary,
  type StatusGroup,
  type HierarchyOutput,
  type HierarchyStatus,
} from '@physalis/contracts';
import type { RevisionConflict } from '@physalis/ui';
import { m } from '@physalis/i18n';

import type { ApiClient } from '../core/client';
import { sendReorder } from '../endpoints/reorder';
import { allLists } from '../mappers/hierarchy';
import { placementOf, moveRequestOf, type Placement, type MoveIntent } from '../mappers/reorder';
import { queryKeys } from '../query-keys/index';
import { readRevisionClash } from './tasks';

export type ListPages = InfiniteData<ListTasksOutput, string | null>;

export interface Origin {
  statusId: ApiTaskSummary['statusId'];
  statusGroup: StatusGroup;
  previousId: string | null;
  nextId: string | null;
  page: number;
}

export interface PageMove {
  taskId: string;
  target: { id: ApiTaskSummary['statusId']; group: StatusGroup };
  placement: Placement;
  statusIds: readonly string[];
}

interface Row {
  item: ApiTaskSummary;
  page: number;
}

function rowsOf(data: ListPages): Row[] {
  return data.pages.flatMap((page, index) => page.items.map((item) => ({ item, page: index })));
}

function pagesOf(data: ListPages, rows: readonly Row[]): ListPages {
  return { ...data, pages: data.pages.map((page, index) => ({ ...page, items: rows.filter((row) => row.page === index).map((row) => row.item) })) };
}

function indexOfTask(rows: readonly Row[], id: string): number {
  return rows.findIndex((row) => row.item.id === id);
}

function besideAnchor(rows: readonly Row[], placement: Placement): { index: number; page: number } | null {
  if (placement.kind === 'end') return null;
  const anchor = indexOfTask(rows, placement.id);
  const row = rows[anchor];
  if (row === undefined) return null;
  return { index: placement.kind === 'after' ? anchor + 1 : anchor, page: row.page };
}

function endOfColumn(rows: readonly Row[], statusId: string, statusIds: readonly string[], fallbackPage: number): { index: number; page: number } {
  const lastInColumn = rows.findLastIndex((row) => row.item.statusId === statusId);
  const last = rows[lastInColumn];
  if (last !== undefined) return { index: lastInColumn + 1, page: last.page };
  const rank = statusIds.indexOf(statusId);
  const later = rank < 0 ? -1 : rows.findIndex((row) => statusIds.indexOf(row.item.statusId) > rank);
  const next = rows[later];
  if (next !== undefined) return { index: later, page: next.page };
  return { index: rows.length, page: rows.at(-1)?.page ?? fallbackPage };
}

export interface MovedPages {
  data: ListPages;
  origin: Origin;
}

export function movePages(data: ListPages, move: PageMove): MovedPages | null {
  const rows = rowsOf(data);
  const from = indexOfTask(rows, move.taskId);
  const row = rows[from];
  if (row === undefined) return null;
  const origin: Origin = {
    statusId: row.item.statusId,
    statusGroup: row.item.statusGroup,
    previousId: rows[from - 1]?.item.id ?? null,
    nextId: rows[from + 1]?.item.id ?? null,
    page: row.page,
  };
  const rest = rows.filter((_, index) => index !== from);
  const at = besideAnchor(rest, move.placement) ?? endOfColumn(rest, move.target.id, move.statusIds, row.page);
  const moved: Row = { item: { ...row.item, statusId: move.target.id, statusGroup: move.target.group }, page: at.page };
  rest.splice(at.index, 0, moved);
  return { data: pagesOf(data, rest), origin };
}

export function restorePages(data: ListPages, taskId: string, origin: Origin): ListPages {
  const rows = rowsOf(data);
  const from = indexOfTask(rows, taskId);
  const row = rows[from];
  if (row === undefined) return data;
  const rest = rows.filter((_, index) => index !== from);
  const lastPage = data.pages.length - 1;
  const previous = origin.previousId === null ? -1 : indexOfTask(rest, origin.previousId);
  const next = origin.nextId === null ? -1 : indexOfTask(rest, origin.nextId);
  const lastOfPage = rest.findLastIndex((candidate) => candidate.page <= Math.min(origin.page, lastPage));
  const index = previous >= 0 ? previous + 1 : next >= 0 ? next : lastOfPage + 1;
  const page = Math.min(Math.max(origin.page, rest[index - 1]?.page ?? 0), rest[index]?.page ?? lastPage);
  rest.splice(index, 0, { item: { ...row.item, statusId: origin.statusId, statusGroup: origin.statusGroup }, page });
  return pagesOf(data, rest);
}

export function confirmPages(data: ListPages, response: ReorderTaskResponse): ListPages {
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      items: page.items.map((item) => (item.id === response.id ? { ...item, revision: Math.max(item.revision, response.revision) } : item)),
    })),
  };
}

export function findTask(entries: readonly (readonly [unknown, ListPages | undefined])[], taskId: string): ApiTaskSummary | null {
  for (const [, data] of entries) {
    for (const page of data?.pages ?? []) {
      const found = page.items.find((item) => item.id === taskId);
      if (found !== undefined) return found;
    }
  }
  return null;
}

export function statusesOfList(hierarchy: HierarchyOutput | undefined, listId: string): HierarchyStatus[] {
  return (hierarchy === undefined ? [] : allLists(hierarchy)).find((list) => list.id === listId)?.statuses ?? [];
}

export interface MoveQueue {
  run<T extends { revision: number | null }>(taskId: string, dragRevision: number, send: (expectedRevision: number) => Promise<T>): Promise<T>;
  pending(): number;
}

export function createMoveQueue(): MoveQueue {
  const chains = new Map<string, { tail: Promise<unknown>; revision: number; size: number }>();
  let pending = 0;
  return {
    run(taskId, dragRevision, send) {
      const chain = chains.get(taskId) ?? { tail: Promise.resolve(), revision: 0, size: 0 };
      chains.set(taskId, chain);
      chain.size += 1;
      pending += 1;
      const result = chain.tail.then(async () => {
        const sent = await send(Math.max(dragRevision, chain.revision));
        if (sent.revision !== null) chain.revision = Math.max(chain.revision, sent.revision);
        return sent;
      });
      chain.tail = result.catch(() => undefined);
      const finish = () => {
        pending -= 1;
        chain.size -= 1;
        if (chain.size === 0) chains.delete(taskId);
      };
      result.then(finish, finish);
      return result;
    },
    pending: () => pending,
  };
}

export interface MoveEnv {
  client: ApiClient;
  queryClient: QueryClient;
  queue: MoveQueue;
  workspaceId: string;
  selfActorId: string | null;
  invalidate: () => void;
}

export type MoveResult =
  | { kind: 'moved'; revision: number; spawnedRef: string | null }
  | { kind: 'conflict'; conflict: RevisionConflict; revision: number }
  | { kind: 'order' }
  | { kind: 'archived' }
  | { kind: 'not-found' };

interface AppliedMove {
  key: readonly unknown[];
  origin: Origin;
}

function cachedPages(queryClient: QueryClient, workspaceId: string, listId: string) {
  return queryClient.getQueriesData<ListPages>({ queryKey: queryKeys.listPages(workspaceId, listId) });
}

function cachedTask(queryClient: QueryClient, workspaceId: string, taskId: string): ApiTaskSummary | null {
  return findTask(queryClient.getQueriesData<ListPages>({ queryKey: queryKeys.lists(workspaceId) }), taskId);
}

export async function moveTask(env: MoveEnv, intent: MoveIntent, dragRevision: number): Promise<MoveResult> {
  const { queryClient, workspaceId } = env;
  const task = cachedTask(queryClient, workspaceId, intent.taskId);
  const applied: AppliedMove[] = [];
  const statuses = task === null ? [] : statusesOfList(queryClient.getQueryData<HierarchyOutput>(queryKeys.hierarchy(workspaceId)), task.listId);
  const target = statuses.find((status) => status.id === (intent.toStatusId ?? task?.statusId));
  if (task !== null && target !== undefined) {
    const move: PageMove = {
      taskId: intent.taskId,
      target: { id: target.id, group: target.group },
      placement: placementOf(intent.beforeId, intent.afterId),
      statusIds: statuses.map((status) => status.id),
    };
    for (const [key, data] of cachedPages(queryClient, workspaceId, task.listId)) {
      const moved = data === undefined ? null : movePages(data, move);
      if (moved === null) continue;
      queryClient.setQueryData(key, moved.data);
      applied.push({ key, origin: moved.origin });
    }
  }

  const restore = () => {
    for (const { key, origin } of applied) {
      queryClient.setQueryData<ListPages>(key, (data) => (data === undefined ? data : restorePages(data, intent.taskId, origin)));
    }
  };

  try {
    const { outcome, expectedRevision } = await env.queue.run(intent.taskId, dragRevision, async (expected) => {
      const sent = await sendReorder(env.client, workspaceId, moveRequestOf(intent, task?.statusId ?? null, expected));
      return { outcome: sent, expectedRevision: expected, revision: sent.kind === 'moved' ? sent.response.revision : null };
    });
    if (outcome.kind === 'moved') {
      for (const { key } of applied) {
        queryClient.setQueryData<ListPages>(key, (data) => (data === undefined ? data : confirmPages(data, outcome.response)));
      }
      return { kind: 'moved', revision: outcome.response.revision, spawnedRef: outcome.response.spawnedRef };
    }
    restore();
    if (outcome.kind === 'revision') return await revisionConflictOfMove(env, intent, task, expectedRevision);
    return { kind: outcome.kind };
  } catch (error) {
    restore();
    throw error;
  } finally {
    if (env.queue.pending() === 0) env.invalidate();
  }
}

async function revisionConflictOfMove(env: MoveEnv, intent: MoveIntent, task: ApiTaskSummary | null, expectedRevision: number): Promise<MoveResult> {
  const changesColumn = intent.toStatusId !== undefined && intent.toStatusId !== task?.statusId;
  const clash = await readRevisionClash(env.client, env.workspaceId, intent.taskId, expectedRevision, [], env.selfActorId);
  if (clash.kind !== 'conflict') return clash;
  return {
    kind: 'conflict',
    revision: clash.revision,
    conflict: { ...clash.conflict, yourChanges: [changesColumn ? m.organize.yourStatus : m.organize.yourPosition] },
  };
}
