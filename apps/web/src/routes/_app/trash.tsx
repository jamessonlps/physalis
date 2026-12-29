import { m } from '@physalis/i18n';
import { toast, TrashScreen, trashItemKey, type TrashAction, type TrashItem } from '@physalis/ui';
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';

import { purgeDocRefusalText, restoreDocFromTrashRefusalText } from '../../api/presenters/doc-trash';
import { purgeRefusalText, restoreFromTrashRefusalText } from '../../api/presenters/trash';
import { trashIsStale } from '../../api/workflows/trash';
import { failureDescription } from '../../containers/use-task-actions';
import { screenStateOf, useRetry, useTrash, useTrashMutations } from '../../data/hooks';

export const Route = createFileRoute('/_app/trash')({ component: TrashRoute });

function traceOf(result: { reason: string; traceId?: string | null }): string | null {
  return result.reason === 'failed' ? (result.traceId ?? null) : null;
}

function TrashRoute() {
  const trash = useTrash();
  const mutations = useTrashMutations();
  const retry = useRetry();
  const [pending, setPending] = useState<Record<string, TrashAction>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const items = trash.data?.items ?? [];

  function begin(key: string, action: TrashAction) {
    setPending((current) => ({ ...current, [key]: action }));
    setErrors((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== key)));
  }

  function finish(key: string, failure: { text: string; stale: boolean } | null) {
    setPending((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== key)));
    if (failure === null) return;
    setErrors((current) => ({ ...current, [key]: failure.text }));
    if (failure.stale) toast(failure.text);
  }

  function restore(item: TrashItem) {
    const key = trashItemKey(item);
    begin(key, 'restore');
    if (item.kind === 'doc') {
      void mutations.restoreDoc(item.id).then((result) => {
        if (!result.ok) {
          finish(key, { text: restoreDocFromTrashRefusalText(result) ?? failureDescription(traceOf(result)), stale: trashIsStale(result) });
          return;
        }
        finish(key, null);
        toast.success(m.trash.docRestored({ ref: item.id }), {
          description: item.archived ? m.trash.restoredToArchived : m.trash.restoredTo({ location: item.location, subtasks: 0 }),
        });
      });
      return;
    }
    void mutations.restore(item.located.task.id).then((result) => {
      if (!result.ok) {
        finish(key, { text: restoreFromTrashRefusalText(result) ?? failureDescription(traceOf(result)), stale: trashIsStale(result) });
        return;
      }
      finish(key, null);
      const withSubtasks = result.restored.length - 1;
      toast.success(m.trash.taskRestored({ ref: item.located.task.ref }), {
        description: m.trash.restoredTo({ location: item.located.location, subtasks: withSubtasks }),
      });
    });
  }

  function purge(item: TrashItem) {
    const key = trashItemKey(item);
    begin(key, 'purge');
    if (item.kind === 'doc') {
      void mutations.purgeDoc(item.id).then((result) => {
        if (!result.ok) {
          finish(key, { text: purgeDocRefusalText(result) ?? failureDescription(traceOf(result)), stale: trashIsStale(result) });
          return;
        }
        finish(key, null);
        toast(m.trash.docPurged({ ref: item.id }));
      });
      return;
    }
    void mutations.purge(item.located.task.id).then((result) => {
      if (!result.ok) {
        finish(key, { text: purgeRefusalText(result) ?? failureDescription(traceOf(result)), stale: trashIsStale(result) });
        return;
      }
      finish(key, null);
      toast(m.trash.taskPurged({ ref: item.located.task.ref }));
    });
  }

  return <TrashScreen state={screenStateOf(trash)} items={items} pending={pending} errors={errors} onRetry={retry} onRestore={restore} onPurge={purge} />;
}
