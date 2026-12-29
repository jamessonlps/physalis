import {
  TaskOutput,
  ListSubtasksOutput,
  ListTaskActivityOutput,
  PAGE_LIMIT_MAX,
  type TaskSummary as ApiTaskSummary,
  type ActivityEntry as ApiActivityEntry,
  type TaskPriority,
  type CreateTaskInput,
  type TaskChanges,
} from '@physalis/contracts';
import type { Priority, TaskPatch, RevisionConflict } from '@physalis/ui';

import type { ApiClient } from '../core/client';
import { isApiError } from '../core/errors';
import { workspacePath, withSignal } from '../core/paths';
import { setTaskTags } from './tags';

export async function fetchTask(client: ApiClient, workspaceId: string, idOrRef: string, signal?: AbortSignal): Promise<TaskOutput | null> {
  try {
    return await client.read({ path: workspacePath(workspaceId, 'tasks', idOrRef), schema: TaskOutput, ...withSignal(signal) });
  } catch (error) {
    if (isApiError(error) && error.kind === 'not-found') return null;
    throw error;
  }
}

export async function fetchSubtasks(client: ApiClient, workspaceId: string, idOrRef: string, signal?: AbortSignal): Promise<ApiTaskSummary[]> {
  const output = await client.read({
    path: workspacePath(workspaceId, 'tasks', idOrRef, 'subtasks'),
    schema: ListSubtasksOutput,
    ...withSignal(signal),
  });
  return output.items;
}

export async function fetchActivity(client: ApiClient, workspaceId: string, idOrRef: string, signal?: AbortSignal): Promise<ApiActivityEntry[]> {
  const entries: ApiActivityEntry[] = [];
  let cursor: string | null = null;
  do {
    const page: ListTaskActivityOutput = await client.read({
      path: workspacePath(workspaceId, 'tasks', idOrRef, 'activity'),
      query: { limit: PAGE_LIMIT_MAX, cursor },
      schema: ListTaskActivityOutput,
      ...withSignal(signal),
    });
    entries.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return entries;
}

export interface NewTask {
  listId: string;
  title: string;
  statusId?: string;
  priority?: Priority;
  parentId?: string;
  dueDate?: string | null;
  descriptionMd?: string;
}

export function toApiPriority(priority: Priority): TaskPriority | null {
  return priority === 'none' ? null : priority;
}

export async function createTask(client: ApiClient, workspaceId: string, task: NewTask): Promise<TaskOutput> {
  const body: CreateTaskInput = {
    listId: task.listId,
    title: task.title,
    ...(task.statusId === undefined ? {} : { statusId: task.statusId }),
    ...(task.priority === undefined ? {} : { priority: toApiPriority(task.priority) }),
    ...(task.parentId === undefined ? {} : { parentTaskId: task.parentId }),
    ...(task.dueDate === undefined ? {} : { dueDate: task.dueDate }),
    ...(task.descriptionMd === undefined ? {} : { descriptionMd: task.descriptionMd }),
  };
  return client.write({ method: 'POST', path: workspacePath(workspaceId, 'tasks'), body, schema: TaskOutput });
}

export function toTaskChanges(patch: TaskPatch): TaskChanges {
  return {
    ...(patch.title === undefined ? {} : { title: patch.title }),
    ...(patch.descriptionMd === undefined ? {} : { descriptionMd: patch.descriptionMd }),
    ...(patch.statusId === undefined ? {} : { statusId: patch.statusId }),
    ...(patch.priority === undefined ? {} : { priority: toApiPriority(patch.priority) }),
    ...(patch.type === undefined ? {} : { taskType: patch.type }),
    ...(patch.startDate === undefined ? {} : { startDate: patch.startDate }),
    ...(patch.dueDate === undefined ? {} : { dueDate: patch.dueDate }),
    ...(patch.assigneeId === undefined ? {} : { assigneeActorId: patch.assigneeId }),
    ...(patch.estimateMinutes === undefined ? {} : { estimateMinutes: patch.estimateMinutes }),
  };
}

export type SaveOutcome =
  | { kind: 'saved'; task: TaskOutput; spawnedRef: string | null }
  | { kind: 'tags-saved' }
  | { kind: 'content-saved' }
  | { kind: 'tags-failed'; task: TaskOutput | null; error: unknown }
  | { kind: 'fields-failed'; task: TaskOutput | null; error: unknown }
  | { kind: 'recurrence-failed'; task: TaskOutput | null; error: unknown }
  | { kind: 'unchanged' }
  | { kind: 'conflict'; revision: number; conflict: RevisionConflict; pending: TaskPatch }
  | { kind: 'archived' }
  | { kind: 'not-found' };

export function isTaskArchived(error: unknown): boolean {
  return isApiError(error) && error.kind === 'validation' && error.issues.some((issue) => issue.code === 'task_archived');
}

export async function saveTagsOnly(client: ApiClient, workspaceId: string, taskId: string, tagIds: readonly string[]): Promise<SaveOutcome> {
  try {
    await setTaskTags(client, workspaceId, taskId, tagIds);
    return { kind: 'tags-saved' };
  } catch (error) {
    if (isTaskArchived(error)) return { kind: 'archived' };
    if (isApiError(error) && error.kind === 'not-found') return { kind: 'not-found' };
    throw error;
  }
}
