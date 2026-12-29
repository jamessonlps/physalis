import type { ActorId, AgentSessionId, DocBlockDigest, DocEditPayload, DocId, DocOperationError, DocOperationId, DocUndoPayload, DocVersionId, RestoreDocVersionPayload, WorkspaceId } from '@physalis/contracts';

export interface CollabDocKey {
  readonly workspaceId: WorkspaceId;
  readonly docItemId: DocId;
}

export interface CollabAuthorizeInput extends CollabDocKey {
  readonly sessionToken: string;
  readonly now: Date;
}

export interface CollabGrant {
  readonly actorId: ActorId;
  readonly schemaVersion: number;
}

export interface CollabDocState {
  readonly state: Uint8Array | null;
  readonly projectionMd: string;
  readonly schemaVersion: number;
  readonly revision: number;
  readonly hasVersions: boolean;
}

export interface CollabVersionContent {
  readonly projectionMd: string;
  readonly blocks: readonly unknown[];
  readonly digest: readonly DocBlockDigest[];
}

export interface CollabOperationContent {
  readonly operationId: DocOperationId;
  readonly before: CollabVersionContent;
  readonly authorsBefore: readonly ActorId[];
  readonly after: CollabVersionContent;
}

export interface CollabStoreInput extends CollabDocKey {
  readonly state: Uint8Array;
  readonly projectionMd: string;
  readonly appliedOperationIds: readonly DocOperationId[];
  readonly schemaVersion: number;
  readonly blocks: readonly unknown[];
  readonly digest: readonly DocBlockDigest[];
  readonly serializerVersion: number;
  readonly authors: readonly ActorId[];
  readonly operationContents: readonly CollabOperationContent[];
}

export interface CollabBaselineInput extends CollabDocKey, CollabVersionContent {
  readonly schemaVersion: number;
  readonly serializerVersion: number;
}

export type CollabBaselineResult = 'created' | 'exists' | 'not_found';

export interface CollabVersion {
  readonly blocks: readonly unknown[];
  readonly digest: readonly DocBlockDigest[];
  readonly schemaVersion: number;
}

export type CollabStoreResult =
  | { readonly kind: 'stored'; readonly revision: number; readonly changed: boolean }
  | { readonly kind: 'too_big' }
  | { readonly kind: 'not_found' };

export interface CollabMaterializeInput extends CollabDocKey {
  readonly state: Uint8Array;
  readonly schemaVersion: number;
}

export interface CollabStaleSchemasInput {
  readonly schemaVersion: number;
  readonly after: CollabDocKey | null;
  readonly limit: number;
}

export interface CollabProjectionInput extends CollabDocKey {
  readonly revision: number;
  readonly projectionMd: string;
  readonly blocksJson: unknown;
  readonly serializerVersion: number;
}

export interface SessionTextVersion {
  readonly versionId: DocVersionId;
  readonly digest: readonly DocBlockDigest[];
  readonly contentHash: string;
  readonly schemaVersion: number;
}

export type SessionTextOperation =
  | { readonly kind: 'versioned'; readonly operationId: DocOperationId; readonly before: SessionTextVersion | null; readonly after: SessionTextVersion }
  | { readonly kind: 'pending'; readonly operationId: DocOperationId }
  | { readonly kind: 'skipped'; readonly operationId: DocOperationId };

export type CollabPendingOperation =
  | { readonly id: DocOperationId; readonly actorId: ActorId; readonly kind: 'append'; readonly contentMd: string }
  | { readonly id: DocOperationId; readonly actorId: ActorId; readonly kind: 'edit'; readonly payload: DocEditPayload }
  | { readonly id: DocOperationId; readonly actorId: ActorId; readonly kind: 'restore'; readonly payload: RestoreDocVersionPayload }
  | { readonly id: DocOperationId; readonly actorId: ActorId; readonly kind: 'undo'; readonly payload: DocUndoPayload }
  | { readonly id: DocOperationId; readonly kind: 'unsupported' };

export interface CollabFailOperationInput extends CollabDocKey {
  readonly operationId: DocOperationId;
  readonly code: DocOperationError;
}

export interface CollabStore {
  authorize(input: CollabAuthorizeInput): Promise<CollabGrant | null>;
  load(doc: CollabDocKey): Promise<CollabDocState | null>;
  store(input: CollabStoreInput): Promise<CollabStoreResult>;
  storeBaseline(input: CollabBaselineInput): Promise<CollabBaselineResult>;
  readVersion(doc: CollabDocKey & { readonly versionId: DocVersionId }): Promise<CollabVersion | null>;
  readSessionTextVersions(doc: CollabDocKey & { readonly sessionId: AgentSessionId; readonly createdBefore: DocOperationId }): Promise<readonly SessionTextOperation[]>;
  readOperationTextVersions(doc: CollabDocKey & { readonly operationId: DocOperationId }): Promise<readonly SessionTextOperation[]>;
  materialize(input: CollabMaterializeInput): Promise<void>;
  staleSchemas(input: CollabStaleSchemasInput): Promise<readonly CollabDocKey[]>;
  publishProjection(input: CollabProjectionInput): Promise<boolean>;
  staleProjections(): Promise<readonly CollabDocKey[]>;
  pendingOperations(doc: CollabDocKey): Promise<readonly CollabPendingOperation[]>;
  failOperation(input: CollabFailOperationInput): Promise<void>;
  health(): Promise<boolean>;
  close(): Promise<void>;
}
