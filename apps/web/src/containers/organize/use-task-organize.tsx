import { ReparentDialog, toast } from '@physalis/ui';
import { useState, type ReactNode } from 'react';
import { m } from '@physalis/i18n';

import { useOrganizeMutations, useParentCandidates } from '../../data/hooks';
import { announceArchiveFailure, announceRestoreFailure } from '../organize-feedback';
import { failureDescription } from '../use-task-actions';
import { useTaskNavigation } from '../use-task-navigation';
import { MoveFlow } from './move-flow';

export function useTaskOrganize(task: { id: string; ref: string; title: string; listId: string; revision: number; subtaskCount: number; parent: { ref: string; title: string } | null } | null) {
  const mutations = useOrganizeMutations();
  const { closeTask } = useTaskNavigation();
  const [dialog, setDialog] = useState<'move' | 'attach' | 'promote' | null>(null);
  const [openedRevision, setOpenedRevision] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [candidateQuery, setCandidateQuery] = useState('');
  const candidates = useParentCandidates(task && dialog === 'attach' ? { id: task.id, ref: task.ref, listId: task.listId } : undefined, candidateQuery);
  const more = candidates.data?.more;

  function reparent(parentRef: string | null) {
    if (!task) return;
    setPending(true);
    void mutations.setParent({ id: task.id, ref: task.ref }, parentRef, openedRevision).then((result) => {
      setPending(false);
      if (!result.ok) {
        setError(result.reason === 'failed' ? failureDescription(result.traceId) : result.message);
        return;
      }
      toast.success(parentRef === null ? m.organize.becameTask({ ref: task.ref }) : m.organize.becameSubtask({ ref: task.ref, parent: parentRef }));
      setDialog(null);
    });
  }

  const dialogs: ReactNode = task ? (
    <>
      {dialog === 'move' ? (
        <MoveFlow
          taskIds={[task.id]}
          currentListId={task.listId}
          onClose={() => {
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === 'attach' || dialog === 'promote' ? (
        <ReparentDialog
          open
          onOpenChange={(open) => {
            if (!open) {
              setDialog(null);
              setError(null);
            }
          }}
          mode={dialog}
          task={{ ref: task.ref, title: task.title, subtaskCount: task.subtaskCount }}
          parent={task.parent}
          candidates={candidates.data?.items ?? []}
          onQueryChange={setCandidateQuery}
          loading={candidates.status === 'pending' || (candidates.data?.loading ?? false)}
          {...(more ? { hasMore: more.hasMore, loadingMore: more.loading, loadMoreError: more.failed, onLoadMore: more.load } : {})}
          pending={pending}
          error={error ?? (candidates.status === 'error' ? m.organize.candidatesFailed : null)}
          onAttach={reparent}
          onPromote={() => {
            reparent(null);
          }}
        />
      ) : null}
    </>
  ) : null;

  return {
    dialogs,
    onMove: () => {
      setDialog('move');
    },
    onReparent: (mode: 'attach' | 'promote') => {
      setError(null);
      setPending(false);
      setOpenedRevision(task?.revision ?? 0);
      setCandidateQuery('');
      setDialog(mode);
    },
    onArchive: () => {
      if (!task) return;
      void mutations.archive([{ id: task.id, revision: task.revision }]).then((result) => {
        if (!result.ok) {
          announceArchiveFailure(task.ref, result);
          return;
        }
        closeTask();
        toast.success(m.organize.refArchived({ ref: task.ref }), {
          description: result.archived.length > 1 ? m.organize.parentArchivedWithSubtasks({ count: result.archived.length - 1 }) : m.organize.itIsArchived,
          action: {
            label: m.common.undo,
            onClick: () => {
              void mutations.restore([task.id]).then((restored) => {
                if (restored.ok) toast(m.organize.archiveUndone, { description: task.ref });
                else announceRestoreFailure(task.ref, restored);
              });
            },
          },
        });
      });
    },
  };
}
