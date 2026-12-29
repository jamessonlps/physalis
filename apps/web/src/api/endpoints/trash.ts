import {
  TRASH_ERROR_CODES,
  DeleteTaskResponse,
  RestoreFromTrashResponse,
  PurgeTrashedTaskResponse,
  ListTrashOutput,
  PAGE_LIMIT_MAX,
} from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { isApiError, type ApiError } from '../core/errors';
import { workspacePath, withSignal } from '../core/paths';

export interface TrashedRef {
  id: string;
  ref: string;
  revision: number;
}

export type DeleteFailureReason = 'not-found' | 'conflict';

export type RestoreFailureReason = 'not-found' | 'not-in-trash' | 'list-gone' | 'parent-in-trash';

export type PurgeFailureReason = 'not-found' | 'not-in-trash';

type Failed = { ok: false; reason: 'failed'; traceId: string | null };

export type DeleteResult = { ok: true; deletedAt: string; deleted: TrashedRef[] } | { ok: false; reason: DeleteFailureReason } | Failed;

export type RestoreFromTrashResult = { ok: true; restored: TrashedRef[] } | { ok: false; reason: RestoreFailureReason } | Failed;

export type PurgeResult = { ok: true; purged: { id: string; ref: string }[] } | { ok: false; reason: PurgeFailureReason } | Failed;

function codesOf(error: ApiError): string[] {
  return error.issues.map((issue) => issue.code);
}

function deleteFailureOf(error: unknown): Exclude<DeleteResult, { ok: true }> {
  if (!isApiError(error)) return { ok: false, reason: 'failed', traceId: null };
  if (error.kind === 'not-found') return { ok: false, reason: 'not-found' };
  if (error.kind === 'conflict' && error.reason === 'revision') return { ok: false, reason: 'conflict' };
  return { ok: false, reason: 'failed', traceId: error.traceId };
}

function restoreFailureOf(error: unknown): Exclude<RestoreFromTrashResult, { ok: true }> {
  if (!isApiError(error)) return { ok: false, reason: 'failed', traceId: null };
  const codes = codesOf(error);
  if (error.kind === 'not-found') return { ok: false, reason: 'not-found' };
  if (error.kind === 'validation' && codes.includes(TRASH_ERROR_CODES.notInTrash)) return { ok: false, reason: 'not-in-trash' };
  if (error.kind === 'validation' && codes.includes(TRASH_ERROR_CODES.listGone)) return { ok: false, reason: 'list-gone' };
  if (error.kind === 'validation' && codes.includes(TRASH_ERROR_CODES.parentInTrash)) return { ok: false, reason: 'parent-in-trash' };
  return { ok: false, reason: 'failed', traceId: error.traceId };
}

function purgeFailureOf(error: unknown): Exclude<PurgeResult, { ok: true }> {
  if (!isApiError(error)) return { ok: false, reason: 'failed', traceId: null };
  if (error.kind === 'not-found') return { ok: false, reason: 'not-found' };
  if (error.kind === 'validation' && codesOf(error).includes(TRASH_ERROR_CODES.notInTrash)) return { ok: false, reason: 'not-in-trash' };
  return { ok: false, reason: 'failed', traceId: error.traceId };
}

export type OnWriteError = (error: unknown) => void;

export async function deleteTask(client: ApiClient, workspaceId: string, taskId: string, expectedRevision: number, onError?: OnWriteError): Promise<DeleteResult> {
  try {
    const query = new URLSearchParams({ expectedRevision: String(expectedRevision) }).toString();
    const response = await client.write({
      method: 'DELETE',
      path: `${workspacePath(workspaceId, 'tasks', taskId)}?${query}`,
      schema: DeleteTaskResponse,
    });
    return { ok: true, deletedAt: response.deletedAt, deleted: response.deleted.map((task) => ({ id: task.id, ref: task.ref, revision: task.revision })) };
  } catch (error) {
    onError?.(error);
    return deleteFailureOf(error);
  }
}

export async function restoreFromTrash(client: ApiClient, workspaceId: string, taskId: string, onError?: OnWriteError): Promise<RestoreFromTrashResult> {
  try {
    const response = await client.write({
      method: 'POST',
      path: workspacePath(workspaceId, 'tasks', taskId, 'restore-from-trash'),
      schema: RestoreFromTrashResponse,
    });
    return { ok: true, restored: response.restored.map((task) => ({ id: task.id, ref: task.ref, revision: task.revision })) };
  } catch (error) {
    onError?.(error);
    return restoreFailureOf(error);
  }
}

export async function purgeFromTrash(client: ApiClient, workspaceId: string, taskId: string, onError?: OnWriteError): Promise<PurgeResult> {
  try {
    const response = await client.write({
      method: 'DELETE',
      path: workspacePath(workspaceId, 'trash', taskId),
      schema: PurgeTrashedTaskResponse,
    });
    return { ok: true, purged: response.purged.map((task) => ({ id: task.id, ref: task.ref })) };
  } catch (error) {
    onError?.(error);
    return purgeFailureOf(error);
  }
}

export interface TrashPageParams {
  cursor?: string | null;
}

export async function fetchTrashPage(client: ApiClient, workspaceId: string, params: TrashPageParams = {}, signal?: AbortSignal): Promise<ListTrashOutput> {
  return client.read({
    path: workspacePath(workspaceId, 'trash'),
    query: { cursor: params.cursor ?? null, limit: PAGE_LIMIT_MAX },
    schema: ListTrashOutput,
    ...withSignal(signal),
  });
}
