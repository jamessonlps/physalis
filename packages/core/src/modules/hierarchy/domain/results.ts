import type {
  ConnectionPlace,
  CreateFolderResponse,
  CreateListResponse,
  CreateSpaceResponse,
  CreateStatusResponse,
  CreateViewResponse,
  DeleteStatusResponse,
  DeleteViewResponse,
  FavoriteKind,
  FavoriteWriteResponse,
  FolderId,
  HierarchyStatus,
  ListId,
  McpHierarchyNode,
  AgentMoveFolderResponse,
  AgentMoveListResponse,
  AgentReorderSpaceResponse,
  MoveFolderResponse,
  MoveListResponse,
  RenameFolderResponse,
  RenameListResponse,
  RenameSpaceResponse,
  ReorderSpaceResponse,
  ReorderStatusResponse,
  ReplaceStatusesResponse,
  SaveOriginViewResponse,
  SpaceId,
  UpdateStatusResponse,
  UpdateViewResponse,
} from '@physalis/contracts';

export interface CreateSpaceResult {
  readonly response: CreateSpaceResponse;
  readonly replayed: boolean;
}

export interface CreateFolderResult {
  readonly response: CreateFolderResponse;
  readonly replayed: boolean;
}

export interface CreateListResult {
  readonly response: CreateListResponse;
  readonly replayed: boolean;
}

export interface RenameSpaceResult {
  readonly response: RenameSpaceResponse;
  readonly replayed: boolean;
}

export interface RenameFolderResult {
  readonly response: RenameFolderResponse;
  readonly replayed: boolean;
}

export interface RenameListResult {
  readonly response: RenameListResponse;
  readonly replayed: boolean;
}

export interface ReorderSpaceResult {
  readonly response: ReorderSpaceResponse;
  readonly replayed: boolean;
}

export interface MoveFolderResult {
  readonly response: MoveFolderResponse;
  readonly replayed: boolean;
}

export interface MoveListResult {
  readonly response: MoveListResponse;
  readonly replayed: boolean;
}

export interface AgentReorderSpaceResult {
  readonly response: AgentReorderSpaceResponse;
  readonly replayed: boolean;
}

export interface AgentMoveFolderResult {
  readonly response: AgentMoveFolderResponse;
  readonly replayed: boolean;
}

export interface AgentMoveListResult {
  readonly response: AgentMoveListResponse;
  readonly replayed: boolean;
}

export interface FavoriteWriteResult {
  readonly response: FavoriteWriteResponse;
  readonly replayed: boolean;
}

export interface CreateViewResult {
  readonly response: CreateViewResponse;
  readonly replayed: boolean;
}

export interface UpdateViewResult {
  readonly response: UpdateViewResponse;
  readonly replayed: boolean;
}

export interface DeleteViewResult {
  readonly response: DeleteViewResponse;
  readonly replayed: boolean;
}

export interface SaveOriginViewResult {
  readonly response: SaveOriginViewResponse;
  readonly replayed: boolean;
}

export interface FavoriteTargetInput {
  readonly kind: FavoriteKind;
  readonly id: string;
}

export interface CreateStatusResult {
  readonly response: CreateStatusResponse;
  readonly replayed: boolean;
}

export interface UpdateStatusResult {
  readonly response: UpdateStatusResponse;
  readonly replayed: boolean;
}

export interface ReorderStatusResult {
  readonly response: ReorderStatusResponse;
  readonly replayed: boolean;
}

export interface DeleteStatusResult {
  readonly response: DeleteStatusResponse;
  readonly replayed: boolean;
}

export interface ReplaceStatusesResult {
  readonly response: ReplaceStatusesResponse;
  readonly replayed: boolean;
}

export type ListStatusSummary = Pick<HierarchyStatus, 'id' | 'name' | 'group'>;

export interface ScopedHierarchy {
  readonly places: ConnectionPlace[];
  readonly nodes: McpHierarchyNode[];
}

export interface ListPath {
  readonly list: { readonly id: ListId; readonly name: string };
  readonly space: { readonly id: SpaceId; readonly name: string };
  readonly folders: readonly { readonly id: FolderId; readonly name: string }[];
}
