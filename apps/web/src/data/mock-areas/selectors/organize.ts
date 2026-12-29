import type { ArchivedItem, MoveDestination, MoveSubject, MutationPlan, ParentCandidate } from '@physalis/ui';

import type { AppState, TaskRecord } from '../engine/types';
import { normalize } from '../../normalize-text';
import { listOf, toSummary, locationOf, actorOf, statusOf, childrenOf, visibleTasks } from './base';
import { matchesRefOrTitle } from './task-detail';

export function archivedItemsOf(state: AppState): ArchivedItem[] {
  return Object.values(state.tasks)
    .filter((task) => task.archived && task.archivedAt !== null && !(task.parentId !== null && state.tasks[task.parentId]?.archived === true))
    .map((task) => {
      const list = listOf(state, task.listId);
      const subtaskCount = Object.values(state.tasks).filter((item) => item.parentId === task.id && item.archived).length;
      return {
        located: {
          task: { ...toSummary(state, task), subtasks: { total: subtaskCount, closed: 0 } },
          location: locationOf(state, task.listId),
          statuses: list?.statuses ?? [],
        },
        archivedAt: task.archivedAt ?? state.now,
        archivedBy: actorOf(state, task.archivedBy ?? state.currentActorId),
        subtaskCount,
      };
    });
}

export function archivedMatching(items: ArchivedItem[], query: string): ArchivedItem[] {
  const terms = normalize(query).split(/\s+/).filter((term) => term !== '');
  return items.filter((item) => {
    const haystack = normalize(`${item.located.task.ref} ${item.located.task.title}`);
    return terms.every((term) => haystack.includes(term));
  });
}

export function moveSubjectsOf(state: AppState, taskIds: string[]): MoveSubject[] {
  return taskIds.flatMap((id) => {
    const task = state.tasks[id];
    if (!task || task.archived) return [];
    const list = listOf(state, task.listId);
    return [
      {
        ref: task.ref,
        title: task.title,
        status: statusOf(list, task.statusId),
        subtasks: childrenOf(state, task.id).map((child) => ({
          ref: child.ref,
          title: child.title,
          status: statusOf(list, child.statusId),
        })),
      },
    ];
  });
}

export function moveDestinationsOf(state: AppState): MoveDestination[] {
  return state.lists.map((list) => ({ listId: list.id, statuses: list.statuses }));
}

export function parentCandidatesOf(state: AppState, task: TaskRecord, query: string): ParentCandidate[] {
  return visibleTasks(state)
    .filter((item) => item.listId === task.listId && item.id !== task.id && matchesRefOrTitle(item, query))
    .sort((a, b) => a.position - b.position)
    .map((item) => ({
      ref: item.ref,
      title: item.title,
      status: statusOf(listOf(state, item.listId), item.statusId),
      blockedReason:
        item.parentId === task.id
          ? `Already a subtask of ${task.ref}.`
          : item.parentId !== null
            ? `Already a subtask of ${state.tasks[item.parentId]?.ref ?? 'another task'}.`
            : null,
    }));
}

export function plansOf(state: AppState): MutationPlan[] {
  return state.plans.map((record) => record.plan);
}

export function pendingPlanCount(state: AppState): number {
  const now = Date.parse(state.now);
  return state.plans.filter((record) => record.plan.state === 'pending' && Date.parse(record.plan.expiresAt) > now).length;
}
