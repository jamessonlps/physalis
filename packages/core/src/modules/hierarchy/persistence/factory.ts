import { createFolderOutcome, createListOutcome, createSpaceOutcome } from './create-structure.ts';
import { getHierarchy } from './hierarchy.ts';
import {
  agentMoveFolderOutcome,
  agentMoveListOutcome,
  agentReorderSpaceOutcome,
  moveFolderOutcome,
  moveListOutcome,
  reorderSpaceOutcome,
} from './move-structure.ts';
import { getListStatuses } from './hierarchy-reads.ts';
import { getListPath, listHierarchyInScope } from './scoped-hierarchy.ts';
import {
  agentRenameFolderOutcome,
  agentRenameListOutcome,
  agentRenameSpaceOutcome,
  renameFolderOutcome,
  renameListOutcome,
  renameSpaceOutcome,
} from './rename-structure.ts';
import { createStatusOutcome, deleteStatusOutcome, listStatuses, reorderStatusOutcome, replaceStatusesOutcome, updateStatusOutcome } from './statuses.ts';
import { listFavorites, setFavoriteOutcome, unsetFavoriteOutcome } from './favorites.ts';
import { createViewOutcome, deleteViewOutcome, listViews, saveOriginViewOutcome, updateViewOutcome } from './views.ts';
import type { HierarchyCore } from '../domain/port.ts';
import { readReaderScope, type CoreDeps } from '../../../shared/persistence/index.ts';

export function createHierarchyCore({ db, indexing }: Pick<CoreDeps, 'db' | 'indexing'>): HierarchyCore {
  return {
    createSpace: (context, input, idempotencyKey, now) => createSpaceOutcome(db, context, input, idempotencyKey, now),
    createFolder: (context, input, idempotencyKey, now) => createFolderOutcome(db, context, input, idempotencyKey, now),
    createList: (context, input, idempotencyKey, now) => createListOutcome(db, context, input, idempotencyKey, now),
    agentRenameSpace: (context, spaceId, input, idempotencyKey, now) => agentRenameSpaceOutcome(db, context, spaceId, input, idempotencyKey, now, indexing),
    agentRenameFolder: (context, folderId, input, idempotencyKey, now) => agentRenameFolderOutcome(db, context, folderId, input, idempotencyKey, now, indexing),
    agentRenameList: (context, listId, input, idempotencyKey, now) => agentRenameListOutcome(db, context, listId, input, idempotencyKey, now, indexing),
    agentReorderSpace: (context, spaceId, input, idempotencyKey, now) => agentReorderSpaceOutcome(db, context, spaceId, input, idempotencyKey, now),
    agentMoveFolder: (context, folderId, input, idempotencyKey, now) => agentMoveFolderOutcome(db, context, folderId, input, idempotencyKey, now, indexing),
    agentMoveList: (context, listId, input, idempotencyKey, now) => agentMoveListOutcome(db, context, listId, input, idempotencyKey, now, indexing),
    getHierarchy: (context) => getHierarchy(db, context),
    getListStatuses: (context, listId) => getListStatuses(db, context, listId),
    listHierarchyInScope: (context) => listHierarchyInScope(db, context, readReaderScope),
    getListPath: (context, listId) => getListPath(db, context, listId),
    renameSpace: (context, spaceId, input, idempotencyKey) => renameSpaceOutcome(db, context, spaceId, input, idempotencyKey, indexing),
    renameFolder: (context, folderId, input, idempotencyKey) => renameFolderOutcome(db, context, folderId, input, idempotencyKey, indexing),
    renameList: (context, listId, input, idempotencyKey) => renameListOutcome(db, context, listId, input, idempotencyKey, indexing),
    reorderSpace: (context, spaceId, input, idempotencyKey) => reorderSpaceOutcome(db, context, spaceId, input, idempotencyKey),
    moveFolder: (context, folderId, input, idempotencyKey) => moveFolderOutcome(db, context, folderId, input, idempotencyKey, indexing),
    moveList: (context, listId, input, idempotencyKey) => moveListOutcome(db, context, listId, input, idempotencyKey, indexing),
    listStatuses: (context, listId) => listStatuses(db, context, listId),
    createStatus: (context, listId, input, idempotencyKey) => createStatusOutcome(db, context, listId, input, idempotencyKey),
    updateStatus: (context, listId, statusId, input, idempotencyKey) => updateStatusOutcome(db, context, listId, statusId, input, idempotencyKey, indexing),
    reorderStatus: (context, listId, statusId, input, idempotencyKey) => reorderStatusOutcome(db, context, listId, statusId, input, idempotencyKey),
    deleteStatus: (context, listId, statusId, query, idempotencyKey) => deleteStatusOutcome(db, context, listId, statusId, query, idempotencyKey, indexing),
    replaceStatuses: (context, listId, input, idempotencyKey) => replaceStatusesOutcome(db, context, listId, input, idempotencyKey, indexing),
    listFavorites: (context) => listFavorites(db, context),
    setFavorite: (context, target, idempotencyKey) => setFavoriteOutcome(db, context, target, idempotencyKey),
    unsetFavorite: (context, target, idempotencyKey) => unsetFavoriteOutcome(db, context, target, idempotencyKey),
    listViews: (context, listId) => listViews(db, context, listId),
    createView: (context, listId, input, idempotencyKey) => createViewOutcome(db, context, listId, input, idempotencyKey),
    updateView: (context, listId, viewId, input, idempotencyKey) => updateViewOutcome(db, context, listId, viewId, input, idempotencyKey),
    deleteView: (context, listId, viewId, idempotencyKey) => deleteViewOutcome(db, context, listId, viewId, idempotencyKey),
    saveOriginView: (context, listId, input, idempotencyKey) => saveOriginViewOutcome(db, context, listId, input, idempotencyKey),
  };
}
