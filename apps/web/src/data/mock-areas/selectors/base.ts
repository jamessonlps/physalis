import {
  checklistProgress,
  type Actor,
  type HierarchyTarget,
  type CustomFieldDef,
  type Tag,
  type TaskChecklist,
  type PathSegment,
  type Status,
  type TaskSummary,
} from '@physalis/ui';

import { UNKNOWN_ACTOR_NAME } from '../../../api/presenters/activity';
import { pathText } from '../../../api/presenters/paths';
import { folderPath } from '../engine/folders';
import type { AppState, ListRecord, TaskRecord } from '../engine/types';

const UNKNOWN_ACTOR: Actor = { id: 'unknown', name: UNKNOWN_ACTOR_NAME, kind: 'human' };
const UNKNOWN_STATUS: Status = { id: 'unknown', name: 'No status', group: 'not-started' };

export function actorOf(state: AppState, id: string): Actor {
  return state.actors[id] ?? UNKNOWN_ACTOR;
}

export function listOf(state: AppState, listId: string): ListRecord | undefined {
  return state.lists.find((list) => list.id === listId);
}

export function statusOf(list: ListRecord | undefined, statusId: string): Status {
  return list?.statuses.find((status) => status.id === statusId) ?? UNKNOWN_STATUS;
}

export function visibleTasks(state: AppState): TaskRecord[] {
  return Object.values(state.tasks).filter((task) => !task.archived);
}

export function childrenOf(state: AppState, taskId: string): TaskRecord[] {
  return visibleTasks(state)
    .filter((task) => task.parentId === taskId)
    .sort((a, b) => a.position - b.position);
}

export function tagsOf(state: AppState, task: TaskRecord): Tag[] {
  return task.tagIds.flatMap((id) => state.tags.find((tag) => tag.id === id) ?? []);
}

export function checklistsOf(state: AppState, taskId: string): TaskChecklist[] {
  return state.checklists
    .filter((checklist) => checklist.taskId === taskId)
    .map((checklist) => ({ id: checklist.id, title: checklist.title, items: checklist.items }));
}

export function toSummary(state: AppState, task: TaskRecord): TaskSummary {
  const list = listOf(state, task.listId);
  const children = childrenOf(state, task.id);
  return {
    id: task.id,
    ref: task.ref,
    title: task.title,
    status: statusOf(list, task.statusId),
    priority: task.priority,
    type: task.type,
    startDate: task.startDate,
    dueDate: task.dueDate,
    estimateMinutes: task.estimateMinutes,
    subtasks: {
      total: children.length,
      closed: children.filter((child) => statusOf(list, child.statusId).group === 'closed').length,
    },
    tags: tagsOf(state, task),
    checklist: checklistProgress(checklistsOf(state, task.id)),
    fields: task.fieldValues,
    assignee: task.assigneeId === null ? null : actorOf(state, task.assigneeId),
    ...blockCounts(state, task.id),
    updatedBy: actorOf(state, task.updatedBy),
    updatedAt: task.updatedAt,
    revision: task.revision,
  };
}

export function blockCounts(state: AppState, taskId: string): { blockedBy: number; blocking: number } {
  let blockedBy = 0;
  let blocking = 0;
  for (const link of state.links) {
    if (link.type !== 'blocks') continue;
    const otherId = link.toId === taskId ? link.fromId : link.fromId === taskId ? link.toId : null;
    if (otherId === null) continue;
    const other = state.tasks[otherId];
    if (!other || other.archived || isClosed(state, other)) continue;
    if (link.toId === taskId) blockedBy += 1;
    else blocking += 1;
  }
  return { blockedBy, blocking };
}

export function folderSegments(state: AppState, folderId: string | null): PathSegment[] {
  return folderPath(state.folders, folderId).map((folder) => ({ id: folder.id, name: folder.name, kind: 'folder' as const }));
}

export function pathOf(state: AppState, listId: string): PathSegment[] {
  const list = listOf(state, listId);
  if (!list) return [];
  const space = state.spaces.find((item) => item.id === list.spaceId);
  return [
    ...(space ? [{ id: space.id, name: space.name, kind: 'space' as const }] : []),
    ...folderSegments(state, list.folderId),
    { id: list.id, name: list.name, kind: 'list' as const },
  ];
}

export function locationOf(state: AppState, listId: string): string {
  return pathText(pathOf(state, listId));
}

export function isClosed(state: AppState, task: TaskRecord): boolean {
  return statusOf(listOf(state, task.listId), task.statusId).group === 'closed';
}

export function taskByRef(state: AppState, ref: string): TaskRecord | undefined {
  const normalized = ref.trim().toUpperCase();
  return Object.values(state.tasks).find((task) => task.ref === normalized && !task.archived);
}

export function listFields(state: AppState, listId: string): CustomFieldDef[] {
  return state.fieldDefs.filter((field) => field.listIds.includes(listId));
}

export function locationPath(state: AppState, location: HierarchyTarget): PathSegment[] {
  if (location.kind === 'list') return pathOf(state, location.id);
  const space =
    location.kind === 'space'
      ? state.spaces.find((item) => item.id === location.id)
      : state.spaces.find((item) => item.id === state.folders.find((folder) => folder.id === location.id)?.spaceId);
  return [
    ...(space ? [{ id: space.id, name: space.name, kind: 'space' as const }] : []),
    ...(location.kind === 'folder' ? folderSegments(state, location.id) : []),
  ];
}
