import type {
  AgentDocLifecycleResponse,
  AppendToDocResponse,
  ArchiveDocResponse,
  DeleteDocResponse,
  PurgeTrashedDocResponse,
  RestoreDocFromTrashResponse,
  CreateDocResponse,
  EditDocResponse,
  AgentMoveDocResponse,
  MoveDocResponse,
  RenameDocResponse,
  RestoreDocResponse,
} from '@physalis/contracts';

export interface CreateDocResult {
  readonly response: CreateDocResponse;
  readonly replayed: boolean;
}

export interface AppendToDocResult {
  readonly response: AppendToDocResponse;
  readonly replayed: boolean;
}

export interface EditDocResult {
  readonly response: EditDocResponse;
  readonly replayed: boolean;
}

export interface MoveDocResult {
  readonly response: MoveDocResponse;
  readonly replayed: boolean;
}

export interface AgentMoveDocResult {
  readonly response: AgentMoveDocResponse;
  readonly replayed: boolean;
}

export interface RenameDocResult {
  readonly response: RenameDocResponse;
  readonly replayed: boolean;
}

export interface RestoreDocResult {
  readonly response: RestoreDocResponse;
  readonly replayed: boolean;
}

export interface ArchiveDocResult {
  readonly response: ArchiveDocResponse;
  readonly replayed: boolean;
}

export interface DeleteDocResult {
  readonly response: DeleteDocResponse;
  readonly replayed: boolean;
}

export interface RestoreDocFromTrashResult {
  readonly response: RestoreDocFromTrashResponse;
  readonly replayed: boolean;
}

export interface PurgeTrashedDocResult {
  readonly response: PurgeTrashedDocResponse;
  readonly replayed: boolean;
}

export interface AgentDocLifecycleResult {
  readonly response: AgentDocLifecycleResponse;
  readonly replayed: boolean;
}
