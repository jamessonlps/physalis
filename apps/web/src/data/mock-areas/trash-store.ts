import type { DeleteResult, PurgeResult, RestoreFromTrashResult } from '../../api/endpoints/trash';
import * as store from './engine/store';
import { deleteIn, purgeIn, restoreIn, type TrashedRecord, type TrashOutcome } from './trash-sim';

let trashed: readonly TrashedRecord[] = [];
const listeners = new Set<() => void>();

export function getTrashed(): readonly TrashedRecord[] {
  return trashed;
}

export function subscribeTrash(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setTrashed(next: readonly TrashedRecord[]) {
  trashed = next;
  for (const listener of listeners) listener();
}

export function resetTrash() {
  setTrashed([]);
}

function apply<T extends { ok: boolean }>(run: (state: ReturnType<typeof store.getState>, current: readonly TrashedRecord[]) => TrashOutcome<T>): T {
  const outcome = run(store.getState(), trashed);
  if (outcome.state !== store.getState()) store.mutate(() => outcome.state);
  if (outcome.trashed !== trashed) setTrashed(outcome.trashed);
  return outcome.result;
}

export function deleteTask(taskId: string, expectedRevision: number): DeleteResult {
  return apply((state, current) => deleteIn(state, current, taskId, expectedRevision));
}

export function restoreFromTrash(taskId: string): RestoreFromTrashResult {
  return apply((state, current) => restoreIn(state, current, taskId));
}

export function purgeFromTrash(taskId: string): PurgeResult {
  return apply((state, current) => purgeIn(state, current, taskId));
}
