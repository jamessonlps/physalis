import {
  matchesFilter,
  PRIORITIES,
  PRIORITY_RANK,
  type HierarchyTarget,
  type CustomFieldUsage,
  type FavoriteItem,
  type FolderNode,
  type ListOption,
  type NotificationItem,
  type RefOption,
  type TagUsage,
  type SpaceNode,
  type TaskSummary,
} from '@physalis/ui';
import { MY_WORK_GROUP_LIMIT } from '@physalis/contracts';

import type { MyWorkParts, WorkIndex, WorkPlace, WorkTasks } from '../../../api/mappers/my-work';
import { weekEndOf } from '../../../api/mappers/my-work-week';
import { parentPathText } from '../../../api/presenters/paths';
import { childFolders } from '../engine/folders';
import type { AppState, FolderRecord, ListRecord, TaskRecord } from '../engine/types';
import type { ListPage, ListView, StatusGroupView } from '../../hook-types';
import { normalize } from '../../normalize-text';
import { visibleTasks, isClosed, listOf, listFields, toSummary, pathOf } from './base';

export function openCount(state: AppState, listId: string): number {
  return visibleTasks(state).filter((task) => task.listId === listId && task.parentId === null && !isClosed(state, task))
    .length;
}

function docNodes(state: AppState, kind: HierarchyTarget['kind'], id: string): { docs: { id: string; title: string }[] } | Record<string, never> {
  const docs = state.docs
    .filter((doc) => doc.location.kind === kind && doc.location.id === id)
    .sort((a, b) => a.position - b.position)
    .map((doc) => ({ id: doc.id, title: doc.title }));
  return docs.length > 0 ? { docs } : {};
}

export function hierarchy(state: AppState): SpaceNode[] {
  const listNode = (list: ListRecord) => ({
    id: list.id,
    name: list.name,
    openCount: openCount(state, list.id),
    ...docNodes(state, 'list', list.id),
  });
  const folderNode = (folder: FolderRecord): FolderNode => {
    const children = childFolders(state.folders, folder.spaceId, folder.id);
    return {
      id: folder.id,
      name: folder.name,
      ...(children.length === 0 ? {} : { folders: children.map(folderNode) }),
      lists: state.lists.filter((list) => list.folderId === folder.id).map(listNode),
      ...docNodes(state, 'folder', folder.id),
    };
  };
  return state.spaces.map((space) => ({
    id: space.id,
    name: space.name,
    folders: childFolders(state.folders, space.id, null).map(folderNode),
    lists: state.lists.filter((list) => list.spaceId === space.id && list.folderId === null).map(listNode),
    ...docNodes(state, 'space', space.id),
  }));
}

function compareTasks(view: ListView) {
  return (a: TaskRecord, b: TaskRecord): number => {
    if (view.sort === 'due') {
      if (a.dueDate !== b.dueDate) {
        if (a.dueDate === null) return 1;
        if (b.dueDate === null) return -1;
        return a.dueDate < b.dueDate ? -1 : 1;
      }
    }
    if (view.sort === 'priority' && a.priority !== b.priority) {
      return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    }
    return a.position - b.position;
  };
}

function filteredTasks(state: AppState, listId: string, view: ListView): TaskRecord[] {
  const list = listOf(state, listId);
  if (!list) return [];
  const terms = normalize(view.query).split(/\s+/).filter((term) => term !== '');
  const fields = listFields(state, listId);
  const closedIds = new Set(list.statuses.filter((status) => status.group === 'closed').map((status) => status.id));
  return visibleTasks(state)
    .filter((task) => task.listId === listId && task.parentId === null)
    .filter((task) => view.showClosed || !closedIds.has(task.statusId))
    .filter((task) => view.priorities.length === 0 || view.priorities.includes(task.priority))
    .filter((task) => view.types.length === 0 || view.types.includes(task.type))
    .filter((task) => view.tagIds.length === 0 || task.tagIds.some((id) => view.tagIds.includes(id)))
    .filter((task) => view.filter === null || matchesFilter(view.filter, toSummary(state, task), state.today, fields))
    .filter((task) => {
      if (terms.length === 0) return true;
      const haystack = normalize(`${task.ref} ${task.title}`);
      return terms.every((term) => haystack.includes(term));
    })
    .sort(compareTasks(view));
}

export function listPage(state: AppState, listId: string, view: ListView, limit: number): ListPage {
  const list = listOf(state, listId);
  const all = filteredTasks(state, listId, view);
  const page = all.slice(0, limit);
  const statuses = (list?.statuses ?? []).filter((status) => view.showClosed || status.group !== 'closed');
  return {
    tasks: page.map((task) => toSummary(state, task)),
    groups: statuses.map((status) => ({
      status,
      tasks: page.filter((task) => task.statusId === status.id).map((task) => toSummary(state, task)),
    })),
    priorityGroups: PRIORITIES.map((priority) => ({
      priority,
      tasks: page.filter((task) => task.priority === priority).map((task) => toSummary(state, task)),
    })),
    loaded: page.length,
    total: all.length,
  };
}

export function sortedSummaries(state: AppState, listId: string, view: ListView): TaskSummary[] {
  return listPage(state, listId, view, Number.MAX_SAFE_INTEGER).tasks;
}

export function groupedTasks(state: AppState, listId: string, view: ListView): StatusGroupView[] {
  return listPage(state, listId, view, Number.MAX_SAFE_INTEGER).groups;
}

export function workIndex(state: AppState): WorkIndex {
  const index = new Map<string, WorkPlace>();
  const add = (list: ListRecord) => {
    index.set(list.id, { path: pathOf(state, list.id), statuses: list.statuses });
  };
  const addFolder = (folder: FolderRecord): void => {
    childFolders(state.folders, folder.spaceId, folder.id).forEach(addFolder);
    state.lists.filter((list) => list.folderId === folder.id).forEach(add);
  };
  for (const space of state.spaces) {
    childFolders(state.folders, space.id, null).forEach(addFolder);
    state.lists.filter((list) => list.spaceId === space.id && list.folderId === null).forEach(add);
  }
  return index;
}

export function myWork(state: AppState, weekStart: string): MyWorkParts {
  const weekEnd = weekEndOf(weekStart);
  const overdueBefore = weekStart < state.today ? weekStart : state.today;
  const dated = visibleTasks(state).filter((task) => task.dueDate !== null);
  const due = (task: TaskRecord) => task.dueDate ?? '';
  const byDueThenPriority = (a: TaskRecord, b: TaskRecord) =>
    due(a) === due(b) ? PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || (a.id < b.id ? -1 : 1) : due(a) < due(b) ? -1 : 1;
  const block = (tasks: TaskRecord[]): WorkTasks => ({
    tasks: tasks
      .sort(byDueThenPriority)
      .slice(0, MY_WORK_GROUP_LIMIT)
      .map((task) => ({ task: toSummary(state, task), listId: task.listId })),
    total: tasks.length,
  });
  const inWeek = (task: TaskRecord) => due(task) >= weekStart && due(task) <= weekEnd;
  return {
    weekStart,
    weekEnd,
    overdue: block(dated.filter((task) => !isClosed(state, task) && due(task) < overdueBefore)),
    week: block(dated.filter((task) => !isClosed(state, task) && inWeek(task))),
    done: block(dated.filter((task) => isClosed(state, task) && inWeek(task))),
  };
}

export function tagUsage(state: AppState): TagUsage[] {
  const tasks = visibleTasks(state);
  return state.tags.map((tag) => ({ ...tag, taskCount: tasks.filter((task) => task.tagIds.includes(tag.id)).length }));
}

export function fieldUsage(state: AppState): CustomFieldUsage[] {
  const tasks = visibleTasks(state);
  return state.fieldDefs.map((field) => ({
    field,
    taskCount: tasks.filter((task) => {
      const value = task.fieldValues[field.id];
      return value !== undefined && value !== null && value !== '';
    }).length,
  }));
}

export function favoritesOf(state: AppState): FavoriteItem[] {
  const lists = state.favoriteListIds.flatMap((id): FavoriteItem[] => {
    const list = listOf(state, id);
    if (!list) return [];
    return [{ kind: 'list', id, name: list.name, location: parentPathText(pathOf(state, id)) }];
  });
  const tasks = visibleTasks(state)
    .filter((task) => task.favorite)
    .map((task): FavoriteItem => ({ kind: 'task', ref: task.ref, title: task.title }));
  return [...lists, ...tasks];
}

export function notificationsOf(state: AppState): NotificationItem[] {
  return state.notifications.flatMap((item): NotificationItem[] => {
    const task = state.tasks[item.taskId];
    if (!task || task.archived) return [];
    return [{ id: item.id, taskRef: task.ref, taskTitle: task.title, fireAt: item.fireAt, sentAt: item.sentAt, recovered: item.recovered, read: item.read }];
  });
}

export function refOptions(state: AppState): RefOption[] {
  return visibleTasks(state).map((task) => ({ ref: task.ref, title: task.title }));
}

export function listOptions(state: AppState): ListOption[] {
  return state.lists.map((list) => ({
    id: list.id,
    name: list.name,
    location: parentPathText(pathOf(state, list.id)),
  }));
}
