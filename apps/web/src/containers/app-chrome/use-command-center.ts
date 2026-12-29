import { m } from '@physalis/i18n';
import { toast } from '@physalis/ui';
import { useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useState } from 'react';

import { captureTaskOf } from '../../api/mappers/quick-capture';
import { captureFailureMessage } from '../../api/presenters/quick-capture';
import { useClock, useListOptions, usePaletteData, usePaletteSearch, useTaskMutations } from '../../data/hooks';
import { failureDescription } from '../use-task-actions';

export function useCommandCenter() {
  const navigate = useNavigate();
  const { lists, recent } = usePaletteData();
  const [paletteQuery, setPaletteQuery] = useState('');
  const searched = usePaletteSearch(paletteQuery);
  const mutations = useTaskMutations();
  const { listId } = useParams({ strict: false });
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const { capture } = useSearch({ from: '__root__' });
  const { today } = useClock();
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const allLists = useListOptions();
  const targetList = allLists.find((list) => list.id === listId) ?? allLists[0];

  function announceCaptured(ref: string, title: string) {
    setCaptureError(null);
    void navigate({
      to: '.',
      search: (prev) => {
        const rest = { ...prev };
        delete rest.capture;
        return rest;
      },
    });
    toast.success(m.shell.taskCreated, {
      description: `${ref} ${title}`,
      action: {
        label: m.common.open,
        onClick: () => {
          void navigate({ to: '/tasks/$ref', params: { ref } });
        },
      },
    });
  }

  return {
    palette: {
      tasks: searched.tasks,
      docs: searched.docs,
      lists,
      recent,
      onQueryChange: setPaletteQuery,
      loading: searched.loading,
      error: searched.error,
      degraded: searched.degraded,
      ...(searched.retry ? { onRetry: searched.retry } : {}),
      onOpenTask: (ref: string) => {
        void navigate({ to: '/tasks/$ref', params: { ref } });
      },
      onOpenDoc: (ref: string) => {
        void navigate({ to: '/docs/$ref', params: { ref } });
      },
      onOpenList: (id: string) => {
        void navigate({ to: '/lists/$listId/board', params: { listId: id } });
      },
      ...(targetList
        ? {
            createTaskHint: m.shell.createTaskHint({ list: targetList.name }),
            onCreateTask: () => {
              void mutations.create({ listId: targetList.id, title: m.shell.newTaskTitle }).then((created) => {
                if (created.ok) {
                  void navigate({ to: '/lists/$listId/board', params: { listId: targetList.id }, search: { task: created.ref } });
                  return;
                }
                toast.error(m.shell.taskNotCreated, {
                  description: created.reason === 'not-found' ? m.shell.listGone : failureDescription(created.traceId),
                });
              });
            },
          }
        : {}),
      onOpenSearch: (query: string) => {
        void navigate({ to: '/search', search: query === '' ? {} : { q: query } });
      },
      onShowShortcuts: () => {
        setShortcutsOpen(true);
      },
    },
    shortcuts: { open: shortcutsOpen, onOpenChange: setShortcutsOpen },
    capture: {
      open: capture === '1',
      onOpenChange: (next: boolean) => {
        setCaptureError(null);
        void navigate({
          to: '.',
          search: (prev) => {
            if (next) return { ...prev, capture: '1' as const };
            const rest = { ...prev };
            delete rest.capture;
            return rest;
          },
        });
      },
      lists: allLists,
      defaultListId: targetList?.id ?? null,
      today,
      error: captureError,
      pending: capturing,
      onSubmit: (input: Parameters<typeof captureTaskOf>[0]) => {
        setCaptureError(null);
        setCapturing(true);
        void mutations.create(captureTaskOf(input)).then((created) => {
          setCapturing(false);
          if (!created.ok) {
            setCaptureError(captureFailureMessage(created, failureDescription));
            return;
          }
          announceCaptured(created.ref, input.title);
        });
      },
    },
  };
}
