import { toast, type BulkChange, type TaskSummary } from '@physalis/ui';
import { useState } from 'react';
import { m } from '@physalis/i18n';

import { bulkKeptText, bulkOccurrencesText, bulkSkippedText } from '../../api/presenters/bulk';
import { useOrganizeMutations } from '../../data/hooks';
import { announceArchiveFailure, announceRestoreFailure } from '../organize-feedback';
import { failureDescription } from '../use-task-actions';
import { MoveFlow } from './move-flow';

function joined(...parts: string[]): string {
  return parts.filter((part) => part !== '').join(' ');
}

export function useBulkActions(listId: string, tasks: TaskSummary[]) {
  const mutations = useOrganizeMutations();
  const [moving, setMoving] = useState<string[] | null>(null);
  const revisions = (ids: string[]) =>
    ids.flatMap((id) => {
      const task = tasks.find((item) => item.id === id);
      return task ? [{ id: task.id, revision: task.revision }] : [];
    });

  return {
    onBulkChange: (ids: string[], change: BulkChange) => {
      void mutations.bulkChange(revisions(ids), change).then((result) => {
        const skipped = bulkSkippedText(result.skipped);
        if (result.changed === 0) {
          if (result.failure !== null) {
            toast.error(m.organize.tasksNotChanged, { description: failureDescription(result.failure.traceId) });
            return;
          }
          toast.error(m.organize.noTaskChanged, { description: joined(m.organize.nothingChanged, skipped) });
          return;
        }
        const spawned = result.spawned.length === 0 ? '' : m.organize.occurrencesCreated({ count: result.spawned.length });
        const rest = result.failure === null ? '' : m.organize.restNotChanged;
        const description = joined(skipped, spawned, rest);
        toast.success(m.organize.tasksChanged({ count: result.changed }), {
          ...(description === '' ? {} : { description }),
          action: {
            label: m.common.undo,
            onClick: () => {
              void mutations.undoBulkChange(result.undo).then((undone) => {
                if (undone.failure !== null && undone.restored === 0) {
                  toast.error(m.organize.undoFailed, { description: failureDescription(undone.failure.traceId) });
                  return;
                }
                const note = joined(bulkKeptText(undone.kept), bulkOccurrencesText(undone.occurrences), undone.failure === null ? '' : m.organize.undoRestFailed);
                toast(m.organize.tasksRestored({ count: undone.restored }), note === '' ? undefined : { description: note });
              });
            },
          },
        });
      });
    },
    onBulkArchive: (ids: string[]) => {
      void mutations.archive(revisions(ids)).then((result) => {
        if (!result.ok) {
          announceArchiveFailure(m.organize.taskCount({ count: ids.length }), result);
          return;
        }
        toast.success(m.organize.tasksArchived({ count: ids.length }), {
          description: result.archived.length > ids.length ? m.organize.archivedWithSubtasks({ count: result.archived.length - ids.length }) : m.organize.itIsArchived,
          action: {
            label: m.common.undo,
            onClick: () => {
              void mutations.restore(ids).then((restored) => {
                if (restored.ok) toast(m.organize.archiveUndone);
                else announceRestoreFailure(m.organize.taskCount({ count: ids.length }), restored);
              });
            },
          },
        });
      });
    },
    onBulkMove: (ids: string[]) => {
      setMoving(ids);
    },
    moveDialog: moving ? (
      <MoveFlow
        key={moving.join(',')}
        taskIds={moving}
        currentListId={listId}
        onClose={() => {
          setMoving(null);
        }}
      />
    ) : null,
  };
}
