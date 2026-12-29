import { listsOfSpace, MoveDialog, toast, type MoveRequest } from '@physalis/ui';
import { useEffect, useRef, useState } from 'react';
import { m } from '@physalis/i18n';

import { useHierarchy, useMoveDestinations, useMoveSubjects, useOrganizeMutations } from '../../data/hooks';
import { announceMoveFailure, announceUndoMove, moveFailureText } from '../organize-feedback';

export function MoveFlow({ taskIds, currentListId, onClose }: { taskIds: string[]; currentListId: string; onClose: () => void }) {
  const selection = useMoveSubjects(taskIds);
  const destinations = useMoveDestinations();
  const spaces = useHierarchy();
  const mutations = useOrganizeMutations();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const reported = useRef(false);
  const subjects = selection.status === 'success' ? selection.data.subjects : [];
  const items = selection.status === 'success' ? selection.data.items : [];
  const unavailable = selection.status === 'error' || (selection.status === 'success' && items.length === 0);

  useEffect(() => {
    if (!unavailable || reported.current) return;
    reported.current = true;
    if (selection.status === 'error') toast.error(m.organize.moveOpenFailed, { description: m.organize.tryAgainShortly });
    else toast.error(m.organize.taskGone);
    onClose();
  }, [unavailable, selection.status, onClose]);

  function move(request: MoveRequest) {
    setPending(true);
    void mutations.move(items, request).then((result) => {
      setPending(false);
      if (!result.ok) {
        if (result.reason === 'same-list' || result.reason === 'mapping') {
          setError(moveFailureText(result));
          return;
        }
        announceMoveFailure(subjects.length === 1 ? (subjects[0]?.ref ?? m.organize.theTask) : m.organize.taskCount({ count: subjects.length }), result);
        onClose();
        return;
      }
      const target = spaces.data?.flatMap(listsOfSpace).find((list) => list.id === request.toListId);
      const withSubtasks = result.moved - subjects.length;
      toast.success(target ? m.organize.tasksMovedTo({ count: subjects.length, list: target.name }) : m.organize.tasksMoved({ count: subjects.length }), {
        description: withSubtasks > 0 ? m.organize.withSubtasksNote({ count: withSubtasks }) : m.organize.refsSame,
        action: {
          label: m.common.undo,
          onClick: () => {
            void mutations.undoMove(result.undo).then((undone) => {
              announceUndoMove(undone, null);
            });
          },
        },
      });
      onClose();
    });
  }

  if (selection.status !== 'success' || unavailable) return null;
  return (
    <MoveDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      subjects={subjects}
      spaces={spaces.data ?? []}
      destinations={destinations}
      currentListId={currentListId}
      pending={pending}
      error={error}
      onMove={move}
    />
  );
}
