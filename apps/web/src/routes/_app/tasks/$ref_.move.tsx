import { MoveTaskScreen, toast, type MoveTaskScreenProps } from '@physalis/ui';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { m } from '@physalis/i18n';

import type { MoveSelection } from '../../../api/mappers/organize';
import { announceMoveFailure, announceUndoMove, moveFailureText } from '../../../containers/organize-feedback';
import { useHierarchy, useMoveDestinations, useMoveSubjects, useOrganizeMutations, useRetry, useTask, type QueryResult } from '../../../data/hooks';

export const Route = createFileRoute('/_app/tasks/$ref_/move')({ component: MoveTaskRoute });

function screenState(task: QueryResult<unknown>, found: boolean, selection: QueryResult<MoveSelection>): MoveTaskScreenProps['state'] {
  if (task.status === 'pending') return 'loading';
  if (task.status === 'error') return 'error';
  if (!found) return 'not-found';
  if (selection.status === 'pending') return 'loading';
  if (selection.status === 'error') return 'error';
  return selection.data.items.length === 0 ? 'not-found' : 'ready';
}

function MoveTaskRoute() {
  const { ref } = Route.useParams();
  const normalized = ref.trim().toUpperCase();
  const task = useTask(normalized);
  const found = task.status === 'success' ? task.data : null;
  const selection = useMoveSubjects(found ? [found.detail.id] : []);
  const destinations = useMoveDestinations();
  const spaces = useHierarchy();
  const mutations = useOrganizeMutations();
  const navigate = useNavigate();
  const retry = useRetry();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  function back(listId: string) {
    void navigate({ to: '/lists/$listId/board', params: { listId }, search: { task: normalized } });
  }

  return (
    <MoveTaskScreen
      state={screenState(task, found !== null, selection)}
      subjects={selection.status === 'success' ? selection.data.subjects : []}
      requestedRef={normalized}
      spaces={spaces.data ?? []}
      destinations={destinations}
      currentListId={found?.listId ?? ''}
      pending={pending}
      error={error}
      onCancel={() => {
        if (found) back(found.listId);
      }}
      onMove={(request) => {
        if (!found || selection.status !== 'success') return;
        setPending(true);
        void mutations.move(selection.data.items, request).then((result) => {
          setPending(false);
          if (!result.ok) {
            if (result.reason === 'same-list' || result.reason === 'mapping') setError(moveFailureText(result));
            else announceMoveFailure(normalized, result);
            return;
          }
          toast.success(m.organize.refMoved({ ref: normalized }), {
            description: result.moved > 1 ? m.organize.withSubtasksNote({ count: result.moved - 1 }) : m.organize.refSame,
            action: {
              label: m.common.undo,
              onClick: () => {
                void mutations.undoMove(result.undo).then((undone) => {
                  announceUndoMove(undone, normalized);
                });
              },
            },
          });
          back(request.toListId);
        });
      }}
      onRetry={retry}
    />
  );
}
