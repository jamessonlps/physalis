import { randomUUID } from 'node:crypto';
import {
  ActorId,
  type AgentSessionId,
  DOC_EDITOR_SCHEMA_VERSION,
  DOC_MAX_BYTES,
  DOC_STATE_MAX_BYTES,
  DocId,
  DocOperationId,
  WorkspaceId,
  DocVersionId,
  utf8Bytes,
  type DocBlockDigest,
  type DocEditPayload,
  type DocOperationError,
  type DocUndoPayload,
  type DocVersionVia,
  type RestoreDocVersionPayload,
} from '@physalis/contracts';
import { docContentHash } from '@physalis/core';
import type {
  CollabBaselineInput,
  CollabBaselineResult,
  CollabVersion,
  CollabVersionContent,
  CollabAuthorizeInput,
  CollabDocKey,
  CollabDocState,
  CollabFailOperationInput,
  CollabGrant,
  CollabMaterializeInput,
  CollabPendingOperation,
  CollabProjectionInput,
  CollabStaleSchemasInput,
  CollabStore,
  CollabStoreInput,
  CollabStoreResult,
  SessionTextOperation,
} from '@physalis/core';

export interface FakeDoc {
  readonly key: CollabDocKey;
  state: Uint8Array | null;
  projectionMd: string;
  schemaVersion: number;
  revision: number;
  visible: boolean;
  projection: { revision: number; markdown: string; blocks: unknown; serializerVersion: number } | null;
}

export type FakeOperation =
  | {
      readonly id: DocOperationId;
      readonly docItemId: DocId;
      readonly actorId: ActorId;
      readonly kind: 'append';
      readonly contentMd: string;
      readonly sessionId: AgentSessionId | null;
      status: 'pending' | 'applied' | DocOperationError;
    }
  | {
      readonly id: DocOperationId;
      readonly docItemId: DocId;
      readonly actorId: ActorId;
      readonly kind: 'edit';
      readonly payload: DocEditPayload;
      readonly sessionId: AgentSessionId | null;
      status: 'pending' | 'applied' | DocOperationError;
    }
  | {
      readonly id: DocOperationId;
      readonly docItemId: DocId;
      readonly actorId: ActorId;
      readonly kind: 'restore';
      readonly payload: RestoreDocVersionPayload;
      status: 'pending' | 'applied' | DocOperationError;
    }
  | {
      readonly id: DocOperationId;
      readonly docItemId: DocId;
      readonly actorId: ActorId;
      readonly kind: 'undo';
      readonly payload: DocUndoPayload;
      status: 'pending' | 'applied' | DocOperationError;
    }
  | {
      readonly id: DocOperationId;
      readonly docItemId: DocId;
      readonly actorId: ActorId;
      readonly kind: 'unsupported';
      status: 'pending' | 'applied' | DocOperationError;
    };

export interface FakeVersion {
  readonly id: DocVersionId;
  readonly docItemId: DocId;
  readonly seq: number;
  readonly via: DocVersionVia;
  readonly operationId: DocOperationId | null;
  authors: ActorId[];
  content: CollabVersionContent;
  readonly schemaVersion: number;
}

type Method =
  | 'authorize'
  | 'load'
  | 'store'
  | 'materialize'
  | 'publishProjection'
  | 'staleProjections'
  | 'staleSchemas'
  | 'pendingOperations'
  | 'failOperation'
  | 'storeBaseline'
  | 'readVersion'
  | 'readSessionTextVersions'
  | 'readOperationTextVersions';

const hashOf = (digest: readonly DocBlockDigest[]): string => docContentHash(digest.map((block) => block.fingerprint));

export class FakeDatabaseError extends Error {
  override readonly name = 'FakeDatabaseError';
}

export class FakeCollabStore implements CollabStore {
  readonly workspaceId = WorkspaceId.parse(randomUUID());
  readonly docs = new Map<string, FakeDoc>();
  readonly operations: FakeOperation[] = [];
  readonly versions: FakeVersion[] = [];
  readonly calls: Method[] = [];
  readonly stores: CollabStoreInput[] = [];
  readonly sessions = new Map<string, { readonly workspaceId: WorkspaceId; readonly actorId: ActorId }>();
  readonly failures = new Map<Method, number>();
  projectionLimit = DOC_MAX_BYTES;
  healthy = true;
  closed = false;

  addDoc(fields: Partial<Omit<FakeDoc, 'key'>> & { readonly workspaceId?: WorkspaceId } = {}): CollabDocKey {
    const key = { workspaceId: fields.workspaceId ?? this.workspaceId, docItemId: DocId.parse(randomUUID()) };
    this.docs.set(key.docItemId, {
      key,
      state: fields.state ?? null,
      projectionMd: fields.projectionMd ?? '',
      schemaVersion: fields.schemaVersion ?? DOC_EDITOR_SCHEMA_VERSION,
      revision: fields.revision ?? 1,
      visible: fields.visible ?? true,
      projection: null,
    });
    return key;
  }

  doc(key: CollabDocKey): FakeDoc {
    const found = this.docs.get(key.docItemId);
    if (found === undefined) throw new Error('fake doc does not exist');
    return found;
  }

  addSession(workspaceId: WorkspaceId = this.workspaceId, actorId: ActorId = ActorId.parse(randomUUID())): string {
    const token = randomUUID();
    this.sessions.set(token, { workspaceId, actorId });
    return token;
  }

  addOperation(key: CollabDocKey, contentMd: string, actorId: ActorId = ActorId.parse(randomUUID()), sessionId: AgentSessionId | null = null): CollabPendingOperation {
    const id = DocOperationId.parse(randomUUID());
    this.operations.push({ id, docItemId: key.docItemId, actorId, kind: 'append', contentMd, sessionId, status: 'pending' });
    return { id, actorId, kind: 'append', contentMd };
  }

  addEditOperation(key: CollabDocKey, payload: DocEditPayload, actorId: ActorId = ActorId.parse(randomUUID()), sessionId: AgentSessionId | null = null): CollabPendingOperation {
    const id = DocOperationId.parse(randomUUID());
    this.operations.push({ id, docItemId: key.docItemId, actorId, kind: 'edit', payload, sessionId, status: 'pending' });
    return { id, actorId, kind: 'edit', payload };
  }

  addUndoOperation(key: CollabDocKey, sessionId: AgentSessionId, actorId: ActorId = ActorId.parse(randomUUID())): CollabPendingOperation {
    const id = DocOperationId.parse(randomUUID());
    const payload = { sessionId };
    this.operations.push({ id, docItemId: key.docItemId, actorId, kind: 'undo', payload, status: 'pending' });
    return { id, actorId, kind: 'undo', payload };
  }

  addOperationUndo(key: CollabDocKey, operationId: DocOperationId, actorId: ActorId = ActorId.parse(randomUUID())): CollabPendingOperation {
    const id = DocOperationId.parse(randomUUID());
    const payload = { operationId };
    this.operations.push({ id, docItemId: key.docItemId, actorId, kind: 'undo', payload, status: 'pending' });
    return { id, actorId, kind: 'undo', payload };
  }

  addRestoreOperation(key: CollabDocKey, payload: RestoreDocVersionPayload, actorId: ActorId = ActorId.parse(randomUUID())): CollabPendingOperation {
    const id = DocOperationId.parse(randomUUID());
    this.operations.push({ id, docItemId: key.docItemId, actorId, kind: 'restore', payload, status: 'pending' });
    return { id, actorId, kind: 'restore', payload };
  }

  addUnsupportedOperation(key: CollabDocKey): CollabPendingOperation {
    const id = DocOperationId.parse(randomUUID());
    this.operations.push({ id, docItemId: key.docItemId, actorId: ActorId.parse(randomUUID()), kind: 'unsupported', status: 'pending' });
    return { id, kind: 'unsupported' };
  }

  addVersion(key: CollabDocKey, content: CollabVersionContent, fields: { readonly via?: DocVersionVia; readonly schemaVersion?: number } = {}): FakeVersion {
    const version: FakeVersion = {
      id: DocVersionId.parse(randomUUID()),
      docItemId: key.docItemId,
      seq: this.versionsOf(key).length + 1,
      via: fields.via ?? 'editor',
      operationId: null,
      authors: [],
      content,
      schemaVersion: fields.schemaVersion ?? DOC_EDITOR_SCHEMA_VERSION,
    };
    this.versions.push(version);
    return version;
  }

  versionsOf(key: CollabDocKey): FakeVersion[] {
    return this.versions.filter((version) => version.docItemId === key.docItemId);
  }

  private capture(key: CollabDocKey, content: CollabVersionContent, authors: readonly ActorId[], operation: FakeOperation | null, schemaVersion: number): void {
    const last = this.versionsOf(key).at(-1);
    if (last !== undefined && hashOf(last.content.digest) === hashOf(content.digest)) return;
    if (operation === null && last === undefined && authors.length === 0) return;
    if (operation === null && last?.via === 'editor') {
      last.content = content;
      last.authors = [...new Set([...last.authors, ...authors])];
      return;
    }
    this.versions.push({
      id: DocVersionId.parse(randomUUID()),
      docItemId: key.docItemId,
      seq: (last?.seq ?? 0) + 1,
      via: operation === null ? 'editor' : operation.kind === 'restore' ? 'restore' : operation.kind === 'undo' ? 'undo' : 'mcp',
      operationId: operation?.id ?? null,
      authors: operation === null ? [...authors] : [operation.actorId],
      content,
      schemaVersion,
    });
  }

  statusOf(id: DocOperationId): FakeOperation['status'] | undefined {
    return this.operations.find((operation) => operation.id === id)?.status;
  }

  failNext(method: Method, times = 1): void {
    this.failures.set(method, times);
  }

  count(method: Method): number {
    return this.calls.filter((call) => call === method).length;
  }

  private enter(method: Method): void {
    this.calls.push(method);
    const left = this.failures.get(method) ?? 0;
    if (left > 0) {
      this.failures.set(method, left - 1);
      throw new FakeDatabaseError('database down');
    }
  }

  private visible(key: CollabDocKey): FakeDoc | undefined {
    const found = this.docs.get(key.docItemId);
    return found !== undefined && found.visible && found.key.workspaceId === key.workspaceId ? found : undefined;
  }

  authorize(input: CollabAuthorizeInput): Promise<CollabGrant | null> {
    this.enter('authorize');
    const session = this.sessions.get(input.sessionToken);
    const doc = this.visible(input);
    if (session === undefined || session.workspaceId !== input.workspaceId || doc === undefined) return Promise.resolve(null);
    return Promise.resolve({ actorId: session.actorId, schemaVersion: doc.schemaVersion });
  }

  load(key: CollabDocKey): Promise<CollabDocState | null> {
    this.enter('load');
    const doc = this.visible(key);
    if (doc === undefined) return Promise.resolve(null);
    return Promise.resolve({ state: doc.state, projectionMd: doc.projectionMd, schemaVersion: doc.schemaVersion, revision: doc.revision, hasVersions: this.versionsOf(key).length > 0 });
  }

  store(input: CollabStoreInput): Promise<CollabStoreResult> {
    this.enter('store');
    this.stores.push(input);
    if (input.state.byteLength > DOC_STATE_MAX_BYTES || utf8Bytes(input.projectionMd) > this.projectionLimit) return Promise.resolve({ kind: 'too_big' });
    const doc = this.docs.get(input.docItemId);
    if (doc === undefined || doc.key.workspaceId !== input.workspaceId) return Promise.resolve({ kind: 'not_found' });
    const changed = doc.state === null || Buffer.compare(Buffer.from(doc.state), Buffer.from(input.state)) !== 0;
    if (changed) {
      doc.state = input.state;
      doc.revision += 1;
    }
    doc.schemaVersion = Math.max(doc.schemaVersion, input.schemaVersion);
    const marked: FakeOperation[] = [];
    for (const operation of this.operations) {
      if (input.appliedOperationIds.includes(operation.id) && operation.status === 'pending') {
        operation.status = 'applied';
        marked.push(operation);
      }
    }
    if (changed) {
      for (const content of input.operationContents) {
        const operation = marked.find((entry) => entry.id === content.operationId);
        if (operation === undefined) continue;
        this.capture(doc.key, content.before, content.authorsBefore, null, input.schemaVersion);
        this.capture(doc.key, content.after, [], operation, input.schemaVersion);
      }
      this.capture(doc.key, { projectionMd: input.projectionMd, blocks: input.blocks, digest: input.digest }, input.authors, null, input.schemaVersion);
    }
    return Promise.resolve({ kind: 'stored', revision: doc.revision, changed });
  }

  storeBaseline(input: CollabBaselineInput): Promise<CollabBaselineResult> {
    this.enter('storeBaseline');
    const doc = this.visible(input);
    if (doc === undefined) return Promise.resolve('not_found');
    if (this.versionsOf(input).length > 0) return Promise.resolve('exists');
    this.versions.push({
      id: DocVersionId.parse(randomUUID()),
      docItemId: input.docItemId,
      seq: 1,
      via: 'baseline',
      operationId: null,
      authors: [],
      content: { projectionMd: input.projectionMd, blocks: input.blocks, digest: input.digest },
      schemaVersion: input.schemaVersion,
    });
    return Promise.resolve('created');
  }

  readVersion(input: CollabDocKey & { readonly versionId: DocVersionId }): Promise<CollabVersion | null> {
    this.enter('readVersion');
    const found = this.versions.find((version) => version.id === input.versionId && version.docItemId === input.docItemId);
    return Promise.resolve(found === undefined ? null : { blocks: found.content.blocks, digest: found.content.digest, schemaVersion: found.schemaVersion });
  }

  readSessionTextVersions(input: CollabDocKey & { readonly sessionId: AgentSessionId; readonly createdBefore: DocOperationId }): Promise<readonly SessionTextOperation[]> {
    this.enter('readSessionTextVersions');
    const bound = this.operations.findIndex((operation) => operation.id === input.createdBefore);
    return Promise.resolve(this.textOperations(input, this.operations.slice(0, bound), (operation) => operation.sessionId === input.sessionId));
  }

  readOperationTextVersions(input: CollabDocKey & { readonly operationId: DocOperationId }): Promise<readonly SessionTextOperation[]> {
    this.enter('readOperationTextVersions');
    return Promise.resolve(this.textOperations(input, this.operations, (operation) => operation.id === input.operationId));
  }

  private textOperations(
    key: CollabDocKey,
    operations: readonly FakeOperation[],
    picks: (operation: Extract<FakeOperation, { readonly kind: 'append' | 'edit' }>) => boolean,
  ): SessionTextOperation[] {
    const side = (version: FakeVersion) => ({ versionId: version.id, digest: version.content.digest, contentHash: hashOf(version.content.digest), schemaVersion: version.schemaVersion });
    return operations
      .filter((operation): operation is Extract<FakeOperation, { readonly kind: 'append' | 'edit' }> => operation.docItemId === key.docItemId && (operation.kind === 'append' || operation.kind === 'edit'))
      .filter(picks)
      .map((operation): SessionTextOperation => {
        if (operation.status === 'pending') return { kind: 'pending', operationId: operation.id };
        const after = this.versions.find((version) => version.operationId === operation.id);
        if (after === undefined) return { kind: 'skipped', operationId: operation.id };
        const before = this.versionsOf(key).filter((version) => version.seq < after.seq).at(-1);
        return { kind: 'versioned', operationId: operation.id, before: before === undefined ? null : side(before), after: side(after) };
      });
  }

  materialize(input: CollabMaterializeInput): Promise<void> {
    this.enter('materialize');
    const doc = this.doc(input);
    if (doc.state === null) {
      doc.state = input.state;
      doc.schemaVersion = input.schemaVersion;
    }
    return Promise.resolve();
  }

  publishProjection(input: CollabProjectionInput): Promise<boolean> {
    this.enter('publishProjection');
    const doc = this.doc(input);
    if (doc.projection !== null && doc.projection.revision >= input.revision) return Promise.resolve(false);
    doc.projection = { revision: input.revision, markdown: input.projectionMd, blocks: input.blocksJson, serializerVersion: input.serializerVersion };
    doc.projectionMd = input.projectionMd;
    return Promise.resolve(true);
  }

  staleProjections(): Promise<readonly CollabDocKey[]> {
    this.enter('staleProjections');
    return Promise.resolve([...this.docs.values()].filter((doc) => doc.state !== null && (doc.projection?.revision ?? 1) < doc.revision).map((doc) => doc.key));
  }

  staleSchemas(input: CollabStaleSchemasInput): Promise<readonly CollabDocKey[]> {
    this.enter('staleSchemas');
    const order = (key: CollabDocKey) => `${key.workspaceId}:${key.docItemId}`;
    const after = input.after === null ? '' : order(input.after);
    return Promise.resolve(
      [...this.docs.values()]
        .filter((doc) => doc.state !== null && doc.visible && doc.schemaVersion < input.schemaVersion && order(doc.key) > after)
        .map((doc) => doc.key)
        .sort((a, b) => order(a).localeCompare(order(b)))
        .slice(0, input.limit),
    );
  }

  pendingOperations(key: CollabDocKey): Promise<readonly CollabPendingOperation[]> {
    this.enter('pendingOperations');
    return Promise.resolve(
      this.operations
        .filter((operation) => operation.docItemId === key.docItemId && operation.status === 'pending')
        .map((operation): CollabPendingOperation => {
          switch (operation.kind) {
            case 'append':
              return { id: operation.id, actorId: operation.actorId, kind: 'append', contentMd: operation.contentMd };
            case 'edit':
              return { id: operation.id, actorId: operation.actorId, kind: 'edit', payload: operation.payload };
            case 'restore':
              return { id: operation.id, actorId: operation.actorId, kind: 'restore', payload: operation.payload };
            case 'undo':
              return { id: operation.id, actorId: operation.actorId, kind: 'undo', payload: operation.payload };
            case 'unsupported':
              return { id: operation.id, kind: 'unsupported' };
          }
        }),
    );
  }

  failOperation(input: CollabFailOperationInput): Promise<void> {
    this.enter('failOperation');
    const operation = this.operations.find((entry) => entry.id === input.operationId);
    if (operation?.status === 'pending') operation.status = input.code;
    return Promise.resolve();
  }

  health(): Promise<boolean> {
    return Promise.resolve(this.healthy);
  }

  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
}
