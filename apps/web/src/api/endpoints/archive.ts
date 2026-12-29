import {
  ArchiveTasksResponse,
  RestoreTasksResponse,
  ListArchivedTasksOutput,
  PAGE_LIMIT_MAX,
  type ArchiveTasksInput,
  type RestoreTasksInput,
} from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { isApiError } from '../core/errors';
import { workspacePath, withSignal } from '../core/paths';
import { fetchTask } from './tasks';

export interface ArchiveItem {
  taskId: string;
  expectedRevision: number;
}

export interface ArchivedRef {
  id: string;
  ref: string;
  revision: number;
}

export type ArchiveFailureReason = 'not-found' | 'already-archived' | 'conflict';

export type RestoreFailureReason = 'not-found' | 'not-archived' | 'parent-archived';

export type ArchiveResult = { ok: true; archived: ArchivedRef[] } | { ok: false; reason: ArchiveFailureReason } | { ok: false; reason: 'failed'; traceId: string | null };

export type RestoreResult = { ok: true; restored: ArchivedRef[] } | { ok: false; reason: RestoreFailureReason } | { ok: false; reason: 'failed'; traceId: string | null };

export function toArchiveBody(items: readonly ArchiveItem[]): ArchiveTasksInput {
  return { tasks: items.map((item) => ({ taskId: item.taskId, expectedRevision: item.expectedRevision })) };
}

export function toRestoreBody(taskIds: readonly string[]): RestoreTasksInput {
  return { taskIds: [...taskIds] };
}

function archiveFailureOf(error: unknown): Exclude<ArchiveResult, { ok: true }> {
  if (!isApiError(error)) return { ok: false, reason: 'failed', traceId: null };
  const codes = error.issues.map((issue) => issue.code);
  if (error.kind === 'not-found') return { ok: false, reason: 'not-found' };
  if (error.kind === 'conflict' && error.reason === 'revision') return { ok: false, reason: 'conflict' };
  if (error.kind === 'validation' && codes.includes('task_archived')) return { ok: false, reason: 'already-archived' };
  return { ok: false, reason: 'failed', traceId: error.traceId };
}

function restoreFailureOf(error: unknown): Exclude<RestoreResult, { ok: true }> {
  if (!isApiError(error)) return { ok: false, reason: 'failed', traceId: null };
  const codes = error.issues.map((issue) => issue.code);
  if (error.kind === 'not-found') return { ok: false, reason: 'not-found' };
  if (error.kind === 'validation' && codes.includes('not_archived')) return { ok: false, reason: 'not-archived' };
  if (error.kind === 'validation' && codes.includes('parent_still_archived')) return { ok: false, reason: 'parent-archived' };
  return { ok: false, reason: 'failed', traceId: error.traceId };
}

export async function archiveTasks(client: ApiClient, workspaceId: string, items: readonly ArchiveItem[]): Promise<ArchiveResult> {
  try {
    const response = await client.write({
      method: 'POST',
      path: workspacePath(workspaceId, 'tasks', 'archive'),
      body: toArchiveBody(items),
      schema: ArchiveTasksResponse,
    });
    return { ok: true, archived: response.archived.map((task) => ({ id: task.id, ref: task.ref, revision: task.revision })) };
  } catch (error) {
    return archiveFailureOf(error);
  }
}

export async function restoreTasks(client: ApiClient, workspaceId: string, taskIds: readonly string[]): Promise<RestoreResult> {
  try {
    const response = await client.write({
      method: 'POST',
      path: workspacePath(workspaceId, 'tasks', 'restore'),
      body: toRestoreBody(taskIds),
      schema: RestoreTasksResponse,
    });
    return { ok: true, restored: response.restored.map((task) => ({ id: task.id, ref: task.ref, revision: task.revision })) };
  } catch (error) {
    return restoreFailureOf(error);
  }
}

export async function fetchArchiveItems(client: ApiClient, workspaceId: string, taskIds: readonly string[], signal?: AbortSignal): Promise<ArchiveItem[]> {
  const items: ArchiveItem[] = [];
  for (const taskId of taskIds) {
    const task = await fetchTask(client, workspaceId, taskId, signal);
    if (task !== null && task.archivedAt === null) items.push({ taskId: task.id, expectedRevision: task.revision });
  }
  return items;
}

export interface ArchivedPageParams {
  q?: string;
  cursor?: string | null;
}

export async function fetchArchivedPage(client: ApiClient, workspaceId: string, params: ArchivedPageParams = {}, signal?: AbortSignal): Promise<ListArchivedTasksOutput> {
  const q = (params.q ?? '').trim();
  return client.read({
    path: workspacePath(workspaceId, 'archived-tasks'),
    query: { q: q === '' ? null : q, cursor: params.cursor ?? null, limit: PAGE_LIMIT_MAX },
    schema: ListArchivedTasksOutput,
    ...withSignal(signal),
  });
}
