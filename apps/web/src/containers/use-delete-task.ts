import { m } from '@physalis/i18n';
import { TASK_TRASHED_TOAST, toast, TRASH_UNDO_LABEL } from '@physalis/ui';
import { useSearch } from '@tanstack/react-router';
import { useCallback, useEffect, useRef } from 'react';

import { useTrashMutations } from '../data/hooks';
import { announceDeleteFailure, announceUndoDeleteFailure } from './organize-feedback';
import { useTaskNavigation } from './use-task-navigation';

export interface DeletableTask {
  id: string;
  ref: string;
  revision: number;
}

export function useDeleteTask(): (task: DeletableTask) => void {
  const mutations = useTrashMutations();
  const { closeTask } = useTaskNavigation();
  const { task: openRef } = useSearch({ from: '__root__' });
  const open = useRef(openRef);
  useEffect(() => {
    open.current = openRef;
  }, [openRef]);

  return useCallback(
    (task) => {
      void mutations.delete(task.id, task.revision).then((result) => {
        if (!result.ok) {
          announceDeleteFailure(task.ref, result);
          return;
        }
        if (open.current !== undefined && result.deleted.some((deleted) => deleted.ref === open.current)) closeTask();
        toast(TASK_TRASHED_TOAST, {
          description: task.ref,
          action: {
            label: TRASH_UNDO_LABEL,
            onClick: () => {
              void mutations.restore(task.id).then((undone) => {
                if (undone.ok) toast(m.tasks.deletionUndone, { description: task.ref });
                else announceUndoDeleteFailure(task.ref, undone);
              });
            },
          },
        });
      });
    },
    [mutations, closeTask],
  );
}
