import { TASK_CHANGE_FIELDS, TaskOutput, TaskRef, type TaskChanges, type TaskChangeField } from '@physalis/contracts';
import type { TaskPatch, RevisionConflict, CustomFieldData, Recurrence } from '@physalis/ui';

import type { ApiClient } from '../core/client';
import { isApiError } from '../core/errors';
import { workspacePath } from '../core/paths';
import { setTaskTags } from '../endpoints/tags';
import { fetchTask, fetchActivity, toTaskChanges, saveTagsOnly, isTaskArchived, type SaveOutcome } from '../endpoints/tasks';
import { revisionConflictOf } from '../mappers/tasks';
import type { ContentPart } from '../presenters/tasks';
import { setTaskRecurrence } from './recurrence';
import { setTaskFields } from './task-fields';

function changedFields(changes: TaskChanges): TaskChangeField[] {
  return TASK_CHANGE_FIELDS.filter((field) => changes[field] !== undefined);
}

export interface OwnWrite {
  from: number;
  to: number;
}

export function rebaseOnOwnWrites(baseRevision: number, writes: readonly OwnWrite[]): number {
  let revision = baseRevision;
  for (const write of writes) if (write.from === revision) revision = write.to;
  return revision;
}

export interface SaveRequest {
  taskId: string;
  patch: TaskPatch;
  expectedRevision: number;
}

const FAILED_KIND = { tags: 'tags-failed', fields: 'fields-failed', recurrence: 'recurrence-failed' } as const satisfies Record<ContentPart, SaveOutcome['kind']>;

export type RevisionClash = { kind: 'conflict'; revision: number; conflict: RevisionConflict } | { kind: 'archived' } | { kind: 'not-found' };

export async function readRevisionClash(
  client: ApiClient,
  workspaceId: string,
  taskId: string,
  expectedRevision: number,
  yourFields: readonly TaskChangeField[],
  selfActorId: string | null,
): Promise<RevisionClash> {
  const current = await fetchTask(client, workspaceId, taskId);
  if (current === null) return { kind: 'not-found' };
  if (current.archivedAt !== null) return { kind: 'archived' };
  const activity = await fetchActivity(client, workspaceId, taskId);
  return {
    kind: 'conflict',
    revision: current.revision,
    conflict: revisionConflictOf(activity, expectedRevision, yourFields, current, selfActorId),
  };
}

interface ContentFailure {
  part: ContentPart;
  error: unknown;
}

async function writeContent(client: ApiClient, workspaceId: string, taskId: string, content: ContentPatch): Promise<ContentFailure | null> {
  let failure: ContentFailure | null = null;
  if (content.tagIds !== undefined) {
    try {
      await setTaskTags(client, workspaceId, taskId, content.tagIds);
    } catch (error) {
      failure = { part: 'tags', error };
    }
  }
  if (content.fields !== undefined) {
    try {
      await setTaskFields(client, workspaceId, taskId, content.fields);
    } catch (error) {
      failure ??= { part: 'fields', error };
    }
  }
  if (content.recurrence !== undefined) {
    try {
      await setTaskRecurrence(client, workspaceId, taskId, content.recurrence);
    } catch (error) {
      failure ??= { part: 'recurrence', error };
    }
  }
  return failure;
}

interface ContentPatch {
  tagIds?: readonly string[];
  fields?: Readonly<Record<string, CustomFieldData>>;
  recurrence?: Recurrence | null;
}

function contentOf(patch: TaskPatch): ContentPatch {
  return {
    ...(patch.tagIds === undefined ? {} : { tagIds: patch.tagIds }),
    ...(patch.fields === undefined || Object.keys(patch.fields).length === 0 ? {} : { fields: patch.fields }),
    ...(patch.recurrence === undefined ? {} : { recurrence: patch.recurrence }),
  };
}

export function isRecurrenceOnly(patch: TaskPatch): boolean {
  return Object.keys(toTaskChanges(patch)).length === 0 && Object.keys(contentOf(patch)).join() === 'recurrence';
}

const UpdatedTask = TaskOutput.extend({ spawnedRef: TaskRef.nullable() });

export async function saveTaskChanges(
  client: ApiClient,
  workspaceId: string,
  request: SaveRequest,
  selfActorId: string | null,
): Promise<SaveOutcome> {
  const changes = toTaskChanges(request.patch);
  const fields = changedFields(changes);
  const content = contentOf(request.patch);
  const parts = Object.keys(content).length;
  if (fields.length === 0) {
    if (parts === 0) return { kind: 'unchanged' };
    if (parts === 1 && content.tagIds !== undefined) return saveTagsOnly(client, workspaceId, request.taskId, content.tagIds);
    return saveContentOnly(client, workspaceId, request.taskId, content);
  }
  try {
    const { spawnedRef, ...task } = await client.write({
      method: 'PATCH',
      path: workspacePath(workspaceId, 'tasks', request.taskId),
      body: { expectedRevision: request.expectedRevision, changes },
      schema: UpdatedTask,
    });
    if (parts === 0) return { kind: 'saved', task, spawnedRef };
    const failure = await writeContent(client, workspaceId, request.taskId, content);
    if (failure === null) return { kind: 'saved', task, spawnedRef };
    return { kind: FAILED_KIND[failure.part], task, error: failure.error };
  } catch (error) {
    if (isTaskArchived(error)) return { kind: 'archived' };
    if (isApiError(error) && error.kind === 'not-found') return { kind: 'not-found' };
    if (!isApiError(error) || error.kind !== 'conflict' || error.reason !== 'revision') throw error;
  }
  const clash = await readRevisionClash(client, workspaceId, request.taskId, request.expectedRevision, fields, selfActorId);
  return clash.kind === 'conflict' ? { ...clash, pending: request.patch } : clash;
}

async function saveContentOnly(client: ApiClient, workspaceId: string, taskId: string, content: ContentPatch): Promise<SaveOutcome> {
  const failure = await writeContent(client, workspaceId, taskId, content);
  if (failure === null) return { kind: 'content-saved' };
  if (isTaskArchived(failure.error)) return { kind: 'archived' };
  if (isApiError(failure.error) && failure.error.kind === 'not-found') return { kind: 'not-found' };
  return { kind: FAILED_KIND[failure.part], task: null, error: failure.error };
}
