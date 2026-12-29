import type { MoveDestination, Status, MoveSubject, ParentCandidate } from '@physalis/ui';
import type { TaskOutput, TaskSummary as ApiTaskSummary } from '@physalis/contracts';
import { m } from '@physalis/i18n';

import type { MoveItem } from '../endpoints/organize';
import { statusIn, toStatusGroup, type HierarchyIndex, type IndexedList } from './hierarchy';

export function toMoveDestinations(index: HierarchyIndex): MoveDestination[] {
  return [...index.values()].map((list) => ({ listId: list.id, statuses: defaultFirst(list) }));
}

function defaultFirst(list: IndexedList): Status[] {
  const groups = [...new Set(list.statuses.map((status) => status.group))];
  return groups.flatMap((group) => {
    const inGroup = list.statuses.filter((status) => status.group === group);
    const preferred = list.defaultStatus[group];
    return preferred === undefined ? inGroup : [preferred, ...inGroup.filter((status) => status.id !== preferred.id)];
  });
}

export interface MoveParts {
  task: TaskOutput;
  subtasks: readonly ApiTaskSummary[];
}

export interface MoveSelection {
  subjects: MoveSubject[];
  items: MoveItem[];
}

export function toMoveSubjects(parts: readonly MoveParts[], index: HierarchyIndex): MoveSelection {
  const visible = parts.filter((part) => part.task.archivedAt === null);
  const chosen = new Set(visible.map((part) => part.task.id));
  const subjects = visible
    .filter((part) => part.task.parentTaskId === null || !chosen.has(part.task.parentTaskId))
    .map(({ task, subtasks }) => ({
      ref: task.ref,
      title: task.title,
      status: statusIn(index, task.listId, task.statusId, 'not-started'),
      subtasks: subtasks.map((subtask) => ({
        ref: subtask.ref,
        title: subtask.title,
        status: statusIn(index, subtask.listId, subtask.statusId, toStatusGroup(subtask.statusGroup)),
      })),
    }));
  return { subjects, items: visible.map((part) => ({ taskId: part.task.id, expectedRevision: part.task.revision })) };
}

function alreadyUnder(ref: string | undefined): string {
  return ref === undefined ? m.organize.alreadySubtaskOfAnother : m.organize.alreadySubtaskOf({ ref });
}

export function toParentCandidates(task: { id: string; ref: string; listId: string }, loaded: readonly ApiTaskSummary[], index: HierarchyIndex): ParentCandidate[] {
  const refs = new Map(loaded.map((item) => [item.id, item.ref]));
  return loaded
    .filter((item) => item.listId === task.listId && item.id !== task.id)
    .map((item) => ({
      ref: item.ref,
      title: item.title,
      status: statusIn(index, item.listId, item.statusId, toStatusGroup(item.statusGroup)),
      blockedReason:
        item.parentTaskId === task.id
          ? m.organize.alreadySubtaskOf({ ref: task.ref })
          : item.parentTaskId !== null
            ? alreadyUnder(refs.get(item.parentTaskId))
            : null,
    }));
}

export interface ParentCandidatesPage {
  items: ParentCandidate[];
  nextCursor: string | null;
}

export function toParentCandidatePages(pages: readonly ParentCandidatesPage[]): ParentCandidate[] {
  const seen = new Set<string>();
  return pages
    .flatMap((page) => page.items)
    .filter((candidate) => {
      if (seen.has(candidate.ref)) return false;
      seen.add(candidate.ref);
      return true;
    });
}
