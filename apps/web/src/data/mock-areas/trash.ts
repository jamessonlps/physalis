import { useMemo, useSyncExternalStore } from 'react';

import * as trashStore from './trash-store';
import * as docTrashStore from './doc-trash-store';
import { trashListOf } from './doc-trash-sim';
import type { TrashData, TrashMutations, QueryResult, DataHooks } from '../hook-types';
import { useAppState, useSimulatedPending, failure, PENDING, success, settle } from './shared';

export function buildTrashMutations(): TrashMutations {
  return {
    delete: (taskId, expectedRevision) => settle(() => trashStore.deleteTask(taskId, expectedRevision)),
    restore: (taskId) => settle(() => trashStore.restoreFromTrash(taskId)),
    purge: (taskId) => settle(() => trashStore.purgeFromTrash(taskId)),
    restoreDoc: (ref) => settle(() => docTrashStore.restoreDocFromTrash(ref)),
    purgeDoc: (ref) => settle(() => docTrashStore.purgeDoc(ref)),
  };
}

function useTrash(): QueryResult<TrashData> {
  const state = useAppState();
  const trashed = useSyncExternalStore(trashStore.subscribeTrash, trashStore.getTrashed, trashStore.getTrashed);
  const pending = useSimulatedPending('trash', state.simulation.slow);
  const data = useMemo((): TrashData => ({ items: trashListOf(state, trashed) }), [state, trashed]);
  if (state.simulation.listError) return failure("Couldn't load Trash.");
  return pending ? PENDING : success(data);
}

function useTrashMutations(): TrashMutations {
  return useMemo(buildTrashMutations, []);
}

export const trashHooks: Pick<DataHooks, 'useTrash' | 'useTrashMutations'> = { useTrash, useTrashMutations };
