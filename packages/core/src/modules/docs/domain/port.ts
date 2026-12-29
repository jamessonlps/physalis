import type {
  DocRestoreOutcome,
  DocVersionOutput,
  ListDocVersionsInput,
  ListDocVersionsOutput,
  ReadDocVersionInput,
  RestoreDocVersionInput,
  RestoreDocVersionResponse,
  AgentMoveDocInput,
  AppendToDocInput,
  CreateDocInput,
  DocOutput,
  EditDocInput,
  ExecutionContextInput,
  ListArchivedDocsInput,
  ListArchivedDocsOutput,
  DocListOrder,
  DocListState,
  ListDocsInput,
  ListDocsInStateOutput,
  ListDocsOutput,
  MoveDocInput,
  RenameDocInput,
} from '@physalis/contracts';

import type {
  AgentDocLifecycleResult,
  AgentMoveDocResult,
  AppendToDocResult,
  ArchiveDocResult,
  CreateDocResult,
  DeleteDocResult,
  EditDocResult,
  PurgeTrashedDocResult,
  MoveDocResult,
  RenameDocResult,
  RestoreDocFromTrashResult,
  RestoreDocResult,
} from './results.ts';

export interface DocsCoreBase {
  getDoc(context: ExecutionContextInput, idOrRef: string): Promise<DocOutput>;
  createAgentDoc(context: ExecutionContextInput, input: CreateDocInput, idempotencyKey: string, now?: Date): Promise<CreateDocResult>;
  appendToDoc(context: ExecutionContextInput, doc: string, input: AppendToDocInput, idempotencyKey: string, now?: Date): Promise<AppendToDocResult>;
  editDoc(context: ExecutionContextInput, doc: string, input: EditDocInput, idempotencyKey: string, now?: Date): Promise<EditDocResult>;
  agentRenameDoc(context: ExecutionContextInput, doc: string, input: RenameDocInput, idempotencyKey: string, now?: Date): Promise<RenameDocResult>;
  agentMoveDoc(context: ExecutionContextInput, doc: string, input: AgentMoveDocInput, idempotencyKey: string, now?: Date): Promise<AgentMoveDocResult>;
  listDocs(context: ExecutionContextInput, input: ListDocsInput): Promise<ListDocsOutput>;
  listDocsInState(context: ExecutionContextInput, input: ListDocsInput, state: DocListState, order?: DocListOrder): Promise<ListDocsInStateOutput>;
  agentArchiveDoc(context: ExecutionContextInput, doc: string, idempotencyKey: string, now?: Date): Promise<AgentDocLifecycleResult>;
  agentDeleteDoc(context: ExecutionContextInput, doc: string, idempotencyKey: string, now?: Date): Promise<AgentDocLifecycleResult>;
  agentRestoreDoc(context: ExecutionContextInput, doc: string, idempotencyKey: string, now?: Date): Promise<AgentDocLifecycleResult>;
  agentRestoreDocFromTrash(context: ExecutionContextInput, doc: string, idempotencyKey: string, now?: Date): Promise<AgentDocLifecycleResult>;
  listDocVersions(context: ExecutionContextInput, doc: string, input: ListDocVersionsInput): Promise<ListDocVersionsOutput>;
  readDocVersion(context: ExecutionContextInput, doc: string, versionId: string, input: ReadDocVersionInput): Promise<DocVersionOutput>;
}

export interface DocsCoreApi {
  createDoc(context: ExecutionContextInput, input: CreateDocInput, idempotencyKey: string): Promise<CreateDocResult>;
  renameDoc(context: ExecutionContextInput, doc: string, input: RenameDocInput, idempotencyKey: string): Promise<RenameDocResult>;
  moveDoc(context: ExecutionContextInput, doc: string, input: MoveDocInput, idempotencyKey: string): Promise<MoveDocResult>;
  restoreDoc(context: ExecutionContextInput, doc: string, idempotencyKey: string): Promise<RestoreDocResult>;
  listArchivedDocs(context: ExecutionContextInput, input: ListArchivedDocsInput): Promise<ListArchivedDocsOutput>;
  archiveDoc(context: ExecutionContextInput, doc: string, idempotencyKey: string): Promise<ArchiveDocResult>;
  deleteDoc(context: ExecutionContextInput, doc: string, idempotencyKey: string): Promise<DeleteDocResult>;
  restoreDocFromTrash(context: ExecutionContextInput, doc: string, idempotencyKey: string): Promise<RestoreDocFromTrashResult>;
  purgeTrashedDoc(context: ExecutionContextInput, doc: string, idempotencyKey: string): Promise<PurgeTrashedDocResult>;
  restoreDocVersion(
    context: ExecutionContextInput,
    doc: string,
    versionId: string,
    input: RestoreDocVersionInput,
    idempotencyKey: string,
  ): Promise<{ readonly response: RestoreDocVersionResponse; readonly replayed: boolean }>;
  readDocRestore(context: ExecutionContextInput, doc: string, operationId: string): Promise<DocRestoreOutcome>;
}

export interface DocsCore extends DocsCoreBase, DocsCoreApi {}
