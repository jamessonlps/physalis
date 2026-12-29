import type { ArchiveDocResult, DeleteDocResult, PurgeDocResult, RestoreDocFromTrashResult } from '../../api/endpoints/doc-trash';
import * as store from './engine/store';
import { archiveDocIn, deleteDocIn, purgeDocIn, restoreDocFromTrashIn, type DocTrashOutcome } from './doc-trash-sim';

function apply<T>(run: (state: ReturnType<typeof store.getState>) => DocTrashOutcome<T>): T {
  const outcome = run(store.getState());
  if (outcome.state !== store.getState()) store.mutate(() => outcome.state);
  return outcome.result;
}

export function archiveDoc(ref: string): ArchiveDocResult {
  return apply((state) => archiveDocIn(state, ref));
}

export function deleteDoc(ref: string): DeleteDocResult {
  return apply((state) => deleteDocIn(state, ref));
}

export function restoreDocFromTrash(ref: string): RestoreDocFromTrashResult {
  return apply((state) => restoreDocFromTrashIn(state, ref));
}

export function purgeDoc(ref: string): PurgeDocResult {
  return apply((state) => purgeDocIn(state, ref));
}
