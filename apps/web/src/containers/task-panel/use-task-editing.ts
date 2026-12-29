import { m } from '@physalis/i18n';
import { toast, type RevisionConflict, type TaskPatch, type TaskScreenConflict, type TaskScreenSubtasks } from '@physalis/ui';
import { useRef, useState } from 'react';

import { subtasksCreatedNotice } from '../../api/presenters/ai-actions';
import { rebaseOnOwnWrites, type OwnWrite } from '../../api/workflows/tasks';
import { useTaskMutations, type MutationResult, type TaskView } from '../../data/hooks';
import { isSimulation } from '../../data/source';
import { announceFailure, announceNextOccurrence, failureDescription } from '../use-task-actions';

interface PendingConflict {
  conflict: RevisionConflict;
  patch: TaskPatch;
  revision: number;
}

export function useTaskEditing(view: TaskView | null, openTask: (ref: string) => void) {
  const mutations = useTaskMutations();
  const [pendingConflict, setPendingConflict] = useState<PendingConflict | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const ownWrites = useRef<OwnWrite[]>([]);

  function save(taskId: string, ref: string, patch: TaskPatch, baseRevision: number): Promise<MutationResult> {
    const run = queue.current.then(async () => {
      const expected = rebaseOnOwnWrites(baseRevision, ownWrites.current);
      const outcome = await mutations.update(taskId, patch, expected);
      const written = outcome.ok ? outcome.revision : 'savedRevision' in outcome ? outcome.savedRevision : undefined;
      if (written !== undefined) ownWrites.current = [...ownWrites.current, { from: expected, to: written }];
      if (!outcome.ok && outcome.reason !== 'conflict') announceFailure(ref, outcome);
      return outcome;
    });
    queue.current = run;
    return run;
  }

  const conflict: TaskScreenConflict = {
    current: pendingConflict?.conflict ?? null,
    onResolve: (choice) => {
      if (!view || !pendingConflict) return;
      if (choice === 'keep-theirs') {
        setPendingConflict(null);
        return;
      }
      void save(view.detail.id, view.detail.ref, pendingConflict.patch, pendingConflict.revision).then((outcome) => {
        if (outcome.ok) {
          setPendingConflict(null);
          toast.success(m.tasks.changeAppliedOnTop);
        } else if (outcome.reason === 'conflict') {
          setPendingConflict({ conflict: outcome.conflict, patch: pendingConflict.patch, revision: outcome.revision });
        } else {
          setPendingConflict(null);
        }
      });
    },
    ...(isSimulation
      ? {
          onSimulate: () => {
            if (!view) return;
            mutations.scheduleAgentEdit(view.detail.id);
            toast(m.tasks.codexWillEdit, {
              description: m.tasks.codexWillEditDescription,
            });
          },
        }
      : {}),
  };

  const subtasks: TaskScreenSubtasks = {
    onChange: (ref, patch) => {
      const subtask = view?.detail.subtaskItems.find((item) => item.ref === ref);
      if (!subtask) return;
      void mutations.update(subtask.id, patch, subtask.revision).then((outcome) => {
        if (outcome.ok) return;
        if (outcome.reason === 'conflict') {
          toast.error(m.tasks.changedWhileEditing({ ref }), { description: m.tasks.openSubtaskToCheck });
          return;
        }
        announceFailure(ref, outcome);
      });
    },
    onCreate: (title) => {
      if (!view) return;
      void mutations.create({ listId: view.listId, title, parentId: view.detail.id }).then((created) => {
        if (created.ok) {
          toast.success(m.tasks.subtaskCreated, { description: `${created.ref} ${title}` });
          return;
        }
        toast.error(m.tasks.subtaskNotCreated, {
          description: created.reason === 'not-found' ? m.tasks.refNoLongerExists({ ref: view.detail.ref }) : failureDescription(created.traceId),
        });
      });
    },
    onCreateMany: (titles) => {
      if (!view) return;
      void Promise.all(titles.map((title) => mutations.create({ listId: view.listId, title, parentId: view.detail.id }))).then((created) => {
        const notice = subtasksCreatedNotice(titles, created, failureDescription);
        if (notice.ok) toast.success(notice.title);
        else toast.error(notice.title, { description: notice.description });
      });
    },
  };

  function onChange(patch: TaskPatch, baseRevision: number) {
    if (!view) return;
    void save(view.detail.id, view.detail.ref, patch, baseRevision).then((outcome) => {
      if (outcome.ok) {
        setPendingConflict(null);
        if (outcome.spawnedRef !== undefined) announceNextOccurrence(outcome.spawnedRef, openTask);
      } else if (outcome.reason === 'conflict') {
        setPendingConflict({ conflict: outcome.conflict, patch, revision: outcome.revision });
      }
    });
  }

  function revisionAfterOwnWrites(revision: number): number {
    return rebaseOnOwnWrites(revision, ownWrites.current);
  }

  return { conflict, subtasks, onChange, revisionAfterOwnWrites };
}
