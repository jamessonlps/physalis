export const DOC_LIFECYCLE_OPERATIONS = ['archive_doc', 'delete_doc', 'restore_doc', 'restore_doc_from_trash'] as const;
export type DocLifecycleOperation = (typeof DOC_LIFECYCLE_OPERATIONS)[number];

export function isDocLifecycleOperation(operation: string): operation is DocLifecycleOperation {
  return DOC_LIFECYCLE_OPERATIONS.some((candidate) => candidate === operation);
}

export interface DocLifecycleState {
  readonly archived: boolean;
  readonly deleted: boolean;
}

export interface SessionDocLifecycleWrite {
  readonly operation: DocLifecycleOperation;
  readonly activityId: string;
}

export function stateBeforeSession(writes: readonly SessionDocLifecycleWrite[], current: DocLifecycleState): DocLifecycleState {
  const archiveWrite = writes.find((write) => write.operation === 'archive_doc' || write.operation === 'restore_doc');
  const trashWrite = writes.find((write) => write.operation === 'delete_doc' || write.operation === 'restore_doc_from_trash');
  return {
    archived: archiveWrite === undefined ? current.archived : archiveWrite.operation === 'restore_doc',
    deleted: trashWrite === undefined ? current.deleted : trashWrite.operation === 'restore_doc_from_trash',
  };
}

export function sameDocState(a: DocLifecycleState, b: DocLifecycleState): boolean {
  return a.archived === b.archived && a.deleted === b.deleted;
}

export interface DocLifecycleUndo {
  readonly effect: 'archive' | 'restore' | 'delete';
  readonly reason: 'archived_by_session' | 'deleted_by_session' | 'restored_by_session';
}

export function lifecycleUndo(current: DocLifecycleState, target: DocLifecycleState): DocLifecycleUndo {
  const effect = target.deleted ? 'delete' : target.archived ? 'archive' : 'restore';
  if (current.deleted && !target.deleted) return { effect, reason: 'deleted_by_session' };
  if (current.archived && !target.archived && !target.deleted) return { effect, reason: 'archived_by_session' };
  return { effect, reason: 'restored_by_session' };
}

export const CREATED_DOC_TARGET: DocLifecycleState = { archived: true, deleted: false };
