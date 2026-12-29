import type { QueryClient } from '@tanstack/react-query';
import {
  ActorId,
  Tag as ApiTag,
  TaskFieldValues,
  type HierarchyOutput,
  type HierarchyStatus,
  type TaskSummary as ApiTaskSummary,
} from '@physalis/contracts';
import type { TagUsage, TaskPatch } from '@physalis/ui';

import { queryKeys } from '../query-keys/index';
import { tagKeys } from '../query-keys/tag';
import { findTask, statusesOfList, type ListPages } from './reorder';

export interface PatchPagesContext {
  tags?: readonly TagUsage[] | undefined;
  statuses?: readonly HierarchyStatus[] | undefined;
}

function resolveTags(tagIds: readonly string[], catalog: readonly TagUsage[]): ApiTag[] | null {
  const resolved: ApiTag[] = [];
  for (const id of tagIds) {
    const tag = catalog.find((candidate) => candidate.id === id);
    if (tag === undefined) return null;
    const parsed = ApiTag.safeParse({ id: tag.id, name: tag.name, color: tag.color });
    if (!parsed.success) return null;
    resolved.push(parsed.data);
  }
  return resolved;
}

function mergeFields(current: ApiTaskSummary['fields'], changes: NonNullable<TaskPatch['fields']>): ApiTaskSummary['fields'] | null {
  const merged = new Map<string, string | number>(Object.entries(current));
  for (const [fieldId, value] of Object.entries(changes)) {
    if (value === null) {
      merged.delete(fieldId);
    } else {
      merged.set(fieldId, value);
    }
  }
  const parsed = TaskFieldValues.safeParse(Object.fromEntries(merged));
  return parsed.success ? parsed.data : null;
}

export function patchTaskSummary(item: ApiTaskSummary, patch: TaskPatch, context: PatchPagesContext = {}): ApiTaskSummary {
  const next: ApiTaskSummary = { ...item };
  if (patch.title !== undefined) next.title = patch.title;
  if (patch.statusId !== undefined && context.statuses !== undefined) {
    const status = context.statuses.find((candidate) => candidate.id === patch.statusId);
    if (status !== undefined) {
      next.statusId = status.id;
      next.statusGroup = status.group;
    }
  }
  if (patch.priority !== undefined) next.priority = patch.priority === 'none' ? null : patch.priority;
  if (patch.type !== undefined) next.taskType = patch.type;
  if (patch.startDate !== undefined) next.startDate = patch.startDate;
  if (patch.dueDate !== undefined) next.dueDate = patch.dueDate;
  if (patch.estimateMinutes !== undefined) next.estimateMinutes = patch.estimateMinutes;
  if (patch.assigneeId === null) {
    next.assigneeActorId = null;
  } else if (patch.assigneeId !== undefined) {
    const parsed = ActorId.safeParse(patch.assigneeId);
    if (parsed.success) next.assigneeActorId = parsed.data;
  }
  if (patch.tagIds !== undefined && context.tags !== undefined) {
    const resolved = resolveTags(patch.tagIds, context.tags);
    if (resolved !== null) next.tags = resolved;
  }
  if (patch.fields !== undefined) {
    const merged = mergeFields(item.fields, patch.fields);
    if (merged !== null) next.fields = merged;
  }
  return next;
}

export interface PatchedPages {
  data: ListPages;
  previous: ApiTaskSummary;
}

export function patchPages(data: ListPages, taskId: string, patch: TaskPatch, context: PatchPagesContext = {}): PatchedPages | null {
  const previous = findTask([[null, data]], taskId);
  if (previous === null) return null;
  return {
    previous,
    data: {
      ...data,
      pages: data.pages.map((page) => ({
        ...page,
        items: page.items.map((item) => (item.id === taskId ? patchTaskSummary(item, patch, context) : item)),
      })),
    },
  };
}

export function replaceTaskInPages(data: ListPages, taskId: string, replacement: ApiTaskSummary): ListPages {
  if (findTask([[null, data]], taskId) === null) return data;
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      items: page.items.map((item) => (item.id === taskId ? replacement : item)),
    })),
  };
}

interface PatchedEntry {
  key: readonly unknown[];
  previous: ApiTaskSummary;
}

export function applyOptimisticTaskPatch(queryClient: QueryClient, workspaceId: string, taskId: string, patch: TaskPatch): () => void {
  const entries = queryClient.getQueriesData<ListPages>({ queryKey: queryKeys.lists(workspaceId) });
  const task = findTask(entries, taskId);
  if (task === null) return () => undefined;

  const tags = queryClient.getQueryData<TagUsage[]>(tagKeys.all(workspaceId));
  const hierarchy = queryClient.getQueryData<HierarchyOutput>(queryKeys.hierarchy(workspaceId));
  const statuses = statusesOfList(hierarchy, task.listId);
  const context: PatchPagesContext = { tags, statuses };

  const patched: PatchedEntry[] = [];
  for (const [key, data] of entries) {
    if (data === undefined) continue;
    const result = patchPages(data, taskId, patch, context);
    if (result === null) continue;
    queryClient.setQueryData(key, result.data);
    patched.push({ key, previous: result.previous });
  }

  return () => {
    for (const { key, previous } of patched) {
      queryClient.setQueryData<ListPages>(key, (data) => (data === undefined ? data : replaceTaskInPages(data, taskId, previous)));
    }
  };
}
