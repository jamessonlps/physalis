import type { TaskPatch, CustomFieldData, BulkChange } from '@physalis/ui';
import {
  TAG_IDS_MAX,
  BULK_UPDATE_TASKS_MAX,
  BulkUpdateTasksResponse,
  UndoBulkUpdateTasksResponse,
  type BulkUpdateTasksInput,
  type BulkChanges,
  type UndoBulkUpdateTasksInput,
} from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { writeFailureOf } from '../core/errors';
import { workspacePath } from '../core/paths';
import { toFieldChanges } from './task-fields';
import { toTaskChanges } from './tasks';

export type CorePatch = Omit<TaskPatch, 'tagIds' | 'fields' | 'recurrence'>;

export interface BulkSkipped {
  ref: string;
  reason: 'conflict' | 'not-found' | 'start-after-due';
}

export interface BulkUndoStep {
  taskId: string;
  afterRevision: number;
  core: CorePatch;
  tagIds?: string[];
  fields?: Record<string, CustomFieldData>;
  spawnedRef?: string;
}

export interface BulkFailure {
  traceId: string | null;
}

export interface BulkResult {
  changed: number;
  skipped: BulkSkipped[];
  undo: BulkUndoStep[];
  spawned: string[];
  failure: BulkFailure | null;
}

export interface BulkUndoResult {
  restored: number;
  kept: number;
  occurrences: number;
  failure: BulkFailure | null;
}

const UNSUPPORTED: readonly (keyof TaskPatch)[] = ['title', 'descriptionMd', 'tagIds', 'recurrence'];

export function toBulkBody(items: readonly { id: string; revision: number }[], change: BulkChange): BulkUpdateTasksInput | null {
  if (UNSUPPORTED.some((field) => change.patch[field] !== undefined)) return null;
  const addTagIds = [...new Set(change.addTagIds ?? [])];
  const removeTagIds = [...new Set(change.removeTagIds ?? [])];
  if (addTagIds.length > TAG_IDS_MAX || removeTagIds.length > TAG_IDS_MAX) return null;
  const changes: BulkChanges = {
    ...toTaskChanges(change.patch),
    ...(change.addTagIds === undefined ? {} : { addTagIds }),
    ...(change.removeTagIds === undefined ? {} : { removeTagIds }),
    ...(change.patch.fields === undefined ? {} : { fields: toFieldChanges(change.patch.fields) }),
  };
  return { tasks: items.map((item) => ({ taskId: item.id, expectedRevision: item.revision })), changes };
}

function chunks<T>(list: readonly T[]): T[][] {
  const result: T[][] = [];
  for (let start = 0; start < list.length; start += BULK_UPDATE_TASKS_MAX) result.push(list.slice(start, start + BULK_UPDATE_TASKS_MAX));
  return result;
}

const SKIP_REASONS = { not_found: 'not-found', archived: 'not-found', conflict: 'conflict', start_after_due: 'start-after-due' } as const;

export async function bulkUpdate(client: ApiClient, workspaceId: string, items: readonly { id: string; revision: number }[], change: BulkChange): Promise<BulkResult> {
  const result: BulkResult = { changed: 0, skipped: [], undo: [], spawned: [], failure: null };
  if (toBulkBody(items, change) === null) return { ...result, failure: { traceId: null } };
  for (const block of chunks(items)) {
    const body = toBulkBody(block, change);
    try {
      const response = await client.write({ method: 'POST', path: workspacePath(workspaceId, 'tasks', 'bulk'), body, schema: BulkUpdateTasksResponse });
      result.changed += response.changed.length;
      for (const task of response.changed) {
        result.undo.push({ taskId: task.id, afterRevision: task.revision, core: {} });
        if (task.spawnedRef !== null) result.spawned.push(task.spawnedRef);
      }
      for (const task of response.skipped) result.skipped.push({ ref: task.ref ?? task.id, reason: SKIP_REASONS[task.reason] });
    } catch (error) {
      const failure = writeFailureOf(error);
      if (failure.reason === 'not-found') {
        for (const item of block) result.skipped.push({ ref: item.id, reason: 'not-found' });
        continue;
      }
      result.failure = { traceId: failure.traceId };
      break;
    }
  }
  return result;
}

export async function undoBulk(client: ApiClient, workspaceId: string, steps: readonly BulkUndoStep[]): Promise<BulkUndoResult> {
  const result: BulkUndoResult = { restored: 0, kept: 0, occurrences: 0, failure: null };
  for (const block of chunks(steps)) {
    const body: UndoBulkUpdateTasksInput = { steps: block.map((step) => ({ taskId: step.taskId, revision: step.afterRevision })) };
    try {
      const response = await client.write({ method: 'POST', path: workspacePath(workspaceId, 'tasks', 'bulk', 'undo'), body, schema: UndoBulkUpdateTasksResponse });
      for (const item of response.items) {
        if (item.effect === 'restored') result.restored += 1;
        else result.kept += 1;
        if (item.keptOccurrence !== null) result.occurrences += 1;
      }
    } catch (error) {
      const failure = writeFailureOf(error);
      if (failure.reason === 'not-found') {
        result.kept += block.length;
        continue;
      }
      result.failure = { traceId: failure.traceId };
      break;
    }
  }
  return result;
}
