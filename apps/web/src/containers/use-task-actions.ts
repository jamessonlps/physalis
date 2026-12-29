import { m } from '@physalis/i18n';
import {
  formatList,
  toast,
  type NewTaskInput,
  type TaskGroup,
  type TaskMove,
  type TaskPatch,
  type TaskReorder,
  type TaskSummary,
} from '@physalis/ui';
import { useCallback } from 'react';

import { contentFailurePhrase } from '../api/presenters/tasks';
import { useTaskMutations, type MoveResult, type MutationResult } from '../data/hooks';
import { useTaskNavigation } from './use-task-navigation';

export function announceNextOccurrence(ref: string, openTask: (ref: string) => void) {
  toast.success(m.tasks.nextOccurrenceCreated, {
    description: m.tasks.nextOccurrenceDescription({ ref }),
    action: {
      label: m.tasks.open,
      onClick: () => {
        openTask(ref);
      },
    },
  });
}

export function failureDescription(traceId: string | null): string {
  return traceId === null ? m.tasks.nothingSavedTryAgain : m.tasks.withTraceId({ description: m.tasks.nothingSavedTryAgain, traceId });
}

export function announceFailure(ref: string, result: Exclude<MutationResult, { ok: true } | { reason: 'conflict' }>) {
  if (result.reason === 'not-found') {
    toast.error(m.tasks.refGone({ ref }), { description: m.tasks.goneDescription });
    return;
  }
  if (result.reason === 'archived') {
    toast.error(m.tasks.refArchived({ ref }), { description: m.tasks.archivedDescription });
    return;
  }
  if (result.failedPart !== undefined) {
    const { title, description } = contentFailurePhrase(result.failedPart, ref, result.savedRevision);
    toast.error(title, {
      description: result.traceId === null ? description : m.tasks.withTraceId({ description, traceId: result.traceId }),
    });
    return;
  }
  toast.error(m.tasks.changeNotSaved({ ref }), { description: failureDescription(result.traceId) });
}

export function useRowUpdate() {
  const mutations = useTaskMutations();
  const { openTask } = useTaskNavigation();

  return useCallback(
    (task: TaskSummary, patch: TaskPatch) => {
      void mutations.update(task.id, patch, task.revision).then((result) => {
        if (result.ok) {
          if (result.spawnedRef !== undefined) announceNextOccurrence(result.spawnedRef, openTask);
          return;
        }
        if (result.reason !== 'conflict') {
          announceFailure(task.ref, result);
          return;
        }
        toast.error(m.tasks.changedWhileEditing({ ref: task.ref }), {
          description: m.tasks.changedByNotSaved({ actor: result.conflict.actor.name, changes: formatList(result.conflict.theirChanges) }),
          action: {
            label: m.tasks.open,
            onClick: () => {
              openTask(task.ref);
            },
          },
        });
      });
    },
    [mutations, openTask],
  );
}

export function useCreateTask(listId: string) {
  const mutations = useTaskMutations();
  const { openTask } = useTaskNavigation();

  return useCallback(
    (input: NewTaskInput) => {
      void mutations
        .create({
          listId,
          title: input.title,
          ...(input.statusId === undefined ? {} : { statusId: input.statusId }),
          ...(input.priority === undefined ? {} : { priority: input.priority }),
        })
        .then((result) => {
          if (result.ok) {
            if (input.open) openTask(result.ref);
            return;
          }
          toast.error(m.tasks.taskNotCreated, {
            description: result.reason === 'not-found' ? m.tasks.listGone : failureDescription(result.traceId),
          });
        });
    },
    [listId, mutations, openTask],
  );
}

function announceMoveFailure(
  task: TaskSummary,
  result: Exclude<MoveResult, { ok: true }>,
  openTask: (ref: string) => void,
  moved: 'card' | 'row',
) {
  if (result.reason === 'conflict') {
    const values = { actor: result.conflict.actor.name, changes: formatList(result.conflict.theirChanges) };
    toast.error(m.tasks.changedWhileDragging({ ref: task.ref }), {
      description: moved === 'card' ? m.tasks.changedByCardBack(values) : m.tasks.changedByRowBack(values),
      action: {
        label: m.tasks.open,
        onClick: () => {
          openTask(task.ref);
        },
      },
    });
    return;
  }
  if (result.reason === 'order') {
    toast.error(m.tasks.notMoved({ ref: task.ref }), {
      description: moved === 'card' ? m.tasks.positionChangedCardBack : m.tasks.positionChangedRowBack,
    });
    return;
  }
  announceFailure(task.ref, result);
}

export function useMoveTask(groups: TaskGroup[], reorderable: boolean) {
  const mutations = useTaskMutations();
  const { openTask } = useTaskNavigation();

  return useCallback(
    (move: TaskMove) => {
      const task = groups.flatMap((group) => group.tasks).find((item) => item.id === move.taskId);
      if (!task) return;
      const neighbors = reorderable ? { beforeId: move.beforeId, afterId: move.afterId } : null;
      void mutations.move(task.id, move.toStatusId, neighbors, task.revision).then((result) => {
        if (result.ok) {
          if (result.spawnedRef !== undefined) announceNextOccurrence(result.spawnedRef, openTask);
          return;
        }
        announceMoveFailure(task, result, openTask, 'card');
      });
    },
    [groups, reorderable, mutations, openTask],
  );
}

export function useReorderTask(groups: TaskGroup[]) {
  const mutations = useTaskMutations();
  const { openTask } = useTaskNavigation();

  return useCallback(
    (move: TaskReorder) => {
      const task = groups.flatMap((group) => group.tasks).find((item) => item.id === move.taskId);
      if (!task) return;
      void mutations.reorder(task.id, { beforeId: move.beforeId, afterId: move.afterId }, task.revision).then((result) => {
        if (!result.ok) announceMoveFailure(task, result, openTask, 'row');
      });
    },
    [groups, mutations, openTask],
  );
}
