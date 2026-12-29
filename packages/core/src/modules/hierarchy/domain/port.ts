import type {
  AgentMoveFolderInput,
  AgentMoveListInput,
  AgentReorderSpaceInput,
  CreateFolderInput,
  CreateListInput,
  CreateSpaceInput,
  CreateStatusInput,
  CreateViewInput,
  DeleteStatusQuery,
  ExecutionContextInput,
  HierarchyOutput,
  ListFavoritesOutput,
  ListStatusesOutput,
  ListViewsOutput,
  MoveFolderInput,
  MoveListInput,
  RenameStructureInput,
  ReorderSpaceInput,
  ReorderStatusInput,
  ReplaceStatusesInput,
  SaveOriginViewInput,
  UpdateStatusInput,
  UpdateViewInput,
} from '@physalis/contracts';

import type { AgentMoveFolderResult, AgentMoveListResult, AgentReorderSpaceResult, CreateFolderResult, CreateListResult, CreateSpaceResult, CreateStatusResult, CreateViewResult, DeleteStatusResult, DeleteViewResult, FavoriteTargetInput, FavoriteWriteResult, ListPath, ListStatusSummary, ScopedHierarchy, MoveFolderResult, MoveListResult, RenameFolderResult, RenameListResult, RenameSpaceResult, ReorderSpaceResult, ReorderStatusResult, ReplaceStatusesResult, SaveOriginViewResult, UpdateStatusResult, UpdateViewResult } from './results.ts';

export interface HierarchyCoreBase {
  createSpace(context: ExecutionContextInput, input: CreateSpaceInput, idempotencyKey: string, now?: Date): Promise<CreateSpaceResult>;
  createFolder(context: ExecutionContextInput, input: CreateFolderInput, idempotencyKey: string, now?: Date): Promise<CreateFolderResult>;
  createList(context: ExecutionContextInput, input: CreateListInput, idempotencyKey: string, now?: Date): Promise<CreateListResult>;
  agentRenameSpace(context: ExecutionContextInput, spaceId: string, input: RenameStructureInput, idempotencyKey: string, now?: Date): Promise<RenameSpaceResult>;
  agentRenameFolder(context: ExecutionContextInput, folderId: string, input: RenameStructureInput, idempotencyKey: string, now?: Date): Promise<RenameFolderResult>;
  agentRenameList(context: ExecutionContextInput, listId: string, input: RenameStructureInput, idempotencyKey: string, now?: Date): Promise<RenameListResult>;
  agentReorderSpace(context: ExecutionContextInput, spaceId: string, input: AgentReorderSpaceInput, idempotencyKey: string, now?: Date): Promise<AgentReorderSpaceResult>;
  agentMoveFolder(context: ExecutionContextInput, folderId: string, input: AgentMoveFolderInput, idempotencyKey: string, now?: Date): Promise<AgentMoveFolderResult>;
  agentMoveList(context: ExecutionContextInput, listId: string, input: AgentMoveListInput, idempotencyKey: string, now?: Date): Promise<AgentMoveListResult>;
  getHierarchy(context: ExecutionContextInput): Promise<HierarchyOutput>;
  getListStatuses(context: ExecutionContextInput, listId: string): Promise<ListStatusSummary[]>;
  listHierarchyInScope(context: ExecutionContextInput): Promise<ScopedHierarchy>;
  getListPath(context: ExecutionContextInput, listId: string): Promise<ListPath>;
}

export interface HierarchyCoreApi {
  renameSpace(context: ExecutionContextInput, spaceId: string, input: RenameStructureInput, idempotencyKey: string): Promise<RenameSpaceResult>;
  renameFolder(context: ExecutionContextInput, folderId: string, input: RenameStructureInput, idempotencyKey: string): Promise<RenameFolderResult>;
  renameList(context: ExecutionContextInput, listId: string, input: RenameStructureInput, idempotencyKey: string): Promise<RenameListResult>;
  reorderSpace(context: ExecutionContextInput, spaceId: string, input: ReorderSpaceInput, idempotencyKey: string): Promise<ReorderSpaceResult>;
  moveFolder(context: ExecutionContextInput, folderId: string, input: MoveFolderInput, idempotencyKey: string): Promise<MoveFolderResult>;
  moveList(context: ExecutionContextInput, listId: string, input: MoveListInput, idempotencyKey: string): Promise<MoveListResult>;
  listStatuses(context: ExecutionContextInput, listId: string): Promise<ListStatusesOutput>;
  createStatus(context: ExecutionContextInput, listId: string, input: CreateStatusInput, idempotencyKey: string): Promise<CreateStatusResult>;
  updateStatus(context: ExecutionContextInput, listId: string, statusId: string, input: UpdateStatusInput, idempotencyKey: string): Promise<UpdateStatusResult>;
  reorderStatus(context: ExecutionContextInput, listId: string, statusId: string, input: ReorderStatusInput, idempotencyKey: string): Promise<ReorderStatusResult>;
  deleteStatus(context: ExecutionContextInput, listId: string, statusId: string, query: DeleteStatusQuery, idempotencyKey: string): Promise<DeleteStatusResult>;
  replaceStatuses(context: ExecutionContextInput, listId: string, input: ReplaceStatusesInput, idempotencyKey: string): Promise<ReplaceStatusesResult>;
  listFavorites(context: ExecutionContextInput): Promise<ListFavoritesOutput>;
  setFavorite(context: ExecutionContextInput, target: FavoriteTargetInput, idempotencyKey: string): Promise<FavoriteWriteResult>;
  unsetFavorite(context: ExecutionContextInput, target: FavoriteTargetInput, idempotencyKey: string): Promise<FavoriteWriteResult>;
  listViews(context: ExecutionContextInput, listId: string): Promise<ListViewsOutput>;
  createView(context: ExecutionContextInput, listId: string, input: CreateViewInput, idempotencyKey: string): Promise<CreateViewResult>;
  updateView(context: ExecutionContextInput, listId: string, viewId: string, input: UpdateViewInput, idempotencyKey: string): Promise<UpdateViewResult>;
  deleteView(context: ExecutionContextInput, listId: string, viewId: string, idempotencyKey: string): Promise<DeleteViewResult>;
  saveOriginView(context: ExecutionContextInput, listId: string, input: SaveOriginViewInput, idempotencyKey: string): Promise<SaveOriginViewResult>;
}

export interface HierarchyCore extends HierarchyCoreBase, HierarchyCoreApi {}
