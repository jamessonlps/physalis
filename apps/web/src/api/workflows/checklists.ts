import { m } from '@physalis/i18n';
import { applyChecklistEdit, type TaskChecklist, type ChecklistEdit, type ChecklistChange } from '@physalis/ui';
import {
  ListChecklistsOutput,
  CreateChecklistResponse,
  RenameChecklistResponse,
  AddChecklistItemResponse,
  UpdateChecklistItemResponse,
  DeleteChecklistItemResponse,
  ReorderChecklistItemsResponse,
} from '@physalis/contracts';
import type { QueryClient, QueryKey } from '@tanstack/react-query';

import type { ApiClient } from '../core/client';
import { isApiError, writeFailureOf, type WriteFailure } from '../core/errors';
import { workspacePath, withSignal } from '../core/paths';
import { deleteChecklist } from '../endpoints/checklists';
import { toChecklist } from '../mappers/checklists';
import { checklistKeys } from '../query-keys/checklist';
import { queryKeys } from '../query-keys/index';

export interface ChecklistsData {
  taskId: string;
  items: TaskChecklist[];
}

export async function fetchChecklists(client: ApiClient, workspaceId: string, idOrRef: string, signal?: AbortSignal): Promise<ChecklistsData> {
  const output = await client.read({
    path: workspacePath(workspaceId, 'tasks', idOrRef, 'checklists'),
    schema: ListChecklistsOutput,
    ...withSignal(signal),
  });
  return { taskId: output.taskId, items: output.items.map(toChecklist) };
}

export async function createChecklist(client: ApiClient, workspaceId: string, taskId: string, title: string): Promise<TaskChecklist> {
  const created = await client.write({
    method: 'POST',
    path: workspacePath(workspaceId, 'tasks', taskId, 'checklists'),
    body: { title },
    schema: CreateChecklistResponse,
  });
  return toChecklist(created);
}

export async function renameChecklist(client: ApiClient, workspaceId: string, checklistId: string, title: string): Promise<TaskChecklist> {
  const renamed = await client.write({
    method: 'PATCH',
    path: workspacePath(workspaceId, 'checklists', checklistId),
    body: { title },
    schema: RenameChecklistResponse,
  });
  return toChecklist(renamed);
}

export async function addChecklistItem(client: ApiClient, workspaceId: string, checklistId: string, text: string): Promise<TaskChecklist> {
  const added = await client.write({
    method: 'POST',
    path: workspacePath(workspaceId, 'checklists', checklistId, 'items'),
    body: { text },
    schema: AddChecklistItemResponse,
  });
  return toChecklist(added);
}

export interface ItemChanges {
  text?: string;
  done?: boolean;
}

export async function updateChecklistItem(
  client: ApiClient,
  workspaceId: string,
  checklistId: string,
  itemId: string,
  changes: ItemChanges,
): Promise<TaskChecklist> {
  const updated = await client.write({
    method: 'PATCH',
    path: workspacePath(workspaceId, 'checklists', checklistId, 'items', itemId),
    body: changes,
    schema: UpdateChecklistItemResponse,
  });
  return toChecklist(updated);
}

export async function deleteChecklistItem(client: ApiClient, workspaceId: string, checklistId: string, itemId: string): Promise<TaskChecklist> {
  const removed = await client.write({
    method: 'DELETE',
    path: workspacePath(workspaceId, 'checklists', checklistId, 'items', itemId),
    schema: DeleteChecklistItemResponse,
  });
  return toChecklist(removed);
}

export async function reorderChecklistItems(client: ApiClient, workspaceId: string, checklistId: string, itemIds: readonly string[]): Promise<TaskChecklist> {
  const reordered = await client.write({
    method: 'PUT',
    path: workspacePath(workspaceId, 'checklists', checklistId, 'items', 'order'),
    body: { itemIds },
    schema: ReorderChecklistItemsResponse,
  });
  return toChecklist(reordered);
}

export function unusedItemId(): never {
  throw new Error(m.tasks.newItemNeedsId);
}

export function editChecklistsData(data: ChecklistsData, checklistId: string, edit: ChecklistEdit, newId: () => string): ChecklistsData {
  const existing = data.items.find((checklist) => checklist.id === checklistId);
  if (existing === undefined) return data;
  const updated = applyChecklistEdit(existing, edit, newId);
  return {
    ...data,
    items: updated === null ? data.items.filter((checklist) => checklist.id !== checklistId) : data.items.map((checklist) => (checklist.id === checklistId ? updated : checklist)),
  };
}

export function withChecklist(data: ChecklistsData, checklist: TaskChecklist): ChecklistsData {
  return data.items.some((candidate) => candidate.id === checklist.id) ? data : { ...data, items: [...data.items, checklist] };
}

export function withNewItems(data: ChecklistsData, checklist: TaskChecklist): ChecklistsData {
  const existing = data.items.find((candidate) => candidate.id === checklist.id);
  if (existing === undefined) return data;
  const known = new Set(existing.items.map((item) => item.id));
  const added = checklist.items.filter((item) => !known.has(item.id));
  if (added.length === 0) return data;
  return { ...data, items: data.items.map((candidate) => (candidate.id === checklist.id ? { ...candidate, items: [...candidate.items, ...added] } : candidate)) };
}

export interface ChecklistQueue {
  run<T>(taskId: string, send: () => Promise<T>): Promise<T>;
  pending(taskId: string): number;
}

export function createChecklistQueue(): ChecklistQueue {
  const chains = new Map<string, { tail: Promise<unknown>; size: number }>();
  return {
    run(taskId, send) {
      const chain = chains.get(taskId) ?? { tail: Promise.resolve(), size: 0 };
      chains.set(taskId, chain);
      chain.size += 1;
      const result = chain.tail.then(send);
      chain.tail = result.catch(() => undefined);
      const finish = () => {
        chain.size -= 1;
        if (chain.size === 0) chains.delete(taskId);
      };
      result.then(finish, finish);
      return result;
    },
    pending: (taskId) => chains.get(taskId)?.size ?? 0,
  };
}

export interface ChecklistEnv {
  client: ApiClient;
  queryClient: QueryClient;
  queue: ChecklistQueue;
  workspaceId: string;
  invalidate: () => void;
}

export type ChecklistOutcome = { ok: true } | ({ ok: false } & WriteFailure) | { ok: false; reason: 'order-mismatch' };

function cachedChecklists(queryClient: QueryClient, workspaceId: string, taskId: string): (readonly [QueryKey, ChecklistsData])[] {
  return queryClient
    .getQueriesData<ChecklistsData>({ queryKey: queryKeys.tasks(workspaceId), predicate: (query) => checklistKeys.isTaskKey(query.queryKey) })
    .flatMap(([key, data]) => (data !== undefined && data.taskId === taskId ? [[key, data] as const] : []));
}

export function isOrderMismatch(error: unknown): boolean {
  return isApiError(error) && error.kind === 'validation' && error.issues.some((issue) => issue.code === 'order_mismatch');
}

async function orIfMissing(request: Promise<unknown>): Promise<void> {
  try {
    await request;
  } catch (error) {
    if (!isApiError(error) || error.kind !== 'not-found') throw error;
  }
}

export async function applyChecklist(env: ChecklistEnv, taskId: string, change: ChecklistChange): Promise<ChecklistOutcome> {
  const { client, queryClient, workspaceId } = env;
  const patch = (transform: (data: ChecklistsData) => ChecklistsData) => {
    for (const [key, data] of cachedChecklists(queryClient, workspaceId, taskId)) queryClient.setQueryData<ChecklistsData>(key, transform(data));
  };
  const removed = (checklistId: string) => {
    patch((data) => editChecklistsData(data, checklistId, { kind: 'delete' }, unusedItemId));
  };

  let send: () => Promise<unknown>;
  if (change.kind === 'add') {
    send = async () => {
      const created = await createChecklist(client, workspaceId, taskId, change.title);
      patch((data) => withChecklist(data, created));
    };
  } else {
    const { checklistId, edit } = change;
    switch (edit.kind) {
      case 'add-item':
        send = async () => {
          const updated = await addChecklistItem(client, workspaceId, checklistId, edit.text);
          patch((data) => withNewItems(data, updated));
        };
        break;
      case 'delete':
        send = async () => {
          await orIfMissing(deleteChecklist(client, workspaceId, checklistId));
          removed(checklistId);
        };
        break;
      case 'rename':
      case 'toggle-item':
      case 'rename-item':
      case 'delete-item':
      case 'reorder-items':
        patch((data) => editChecklistsData(data, checklistId, edit, unusedItemId));
        send = () => sendOptimistic(client, workspaceId, checklistId, edit);
    }
  }

  try {
    await env.queue.run(taskId, send);
    return { ok: true };
  } catch (error) {
    if (isOrderMismatch(error)) return { ok: false, reason: 'order-mismatch' };
    return { ok: false, ...writeFailureOf(error) };
  } finally {
    if (env.queue.pending(taskId) === 0) env.invalidate();
  }
}

function sendOptimistic(
  client: ApiClient,
  workspaceId: string,
  checklistId: string,
  edit: Exclude<ChecklistEdit, { kind: 'add-item' | 'delete' }>,
): Promise<unknown> {
  switch (edit.kind) {
    case 'rename':
      return renameChecklist(client, workspaceId, checklistId, edit.title);
    case 'toggle-item':
      return updateChecklistItem(client, workspaceId, checklistId, edit.itemId, { done: edit.done });
    case 'rename-item':
      return updateChecklistItem(client, workspaceId, checklistId, edit.itemId, { text: edit.text });
    case 'delete-item':
      return orIfMissing(deleteChecklistItem(client, workspaceId, checklistId, edit.itemId));
    case 'reorder-items':
      return reorderChecklistItems(client, workspaceId, checklistId, edit.itemIds);
  }
}
