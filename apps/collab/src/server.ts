import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { Hocuspocus, type beforeHandleMessagePayload, type Document, type onAuthenticatePayload, type onStoreDocumentPayload } from '@hocuspocus/server';
import {
  ActorId,
  DOC_EDITOR_SCHEMA_VERSION,
  DOC_MAX_BYTES,
  DOC_STATE_MAX_BYTES,
  COLLAB_STORED_TYPE,
  COLLAB_UNAVAILABLE_REASON,
  DocId,
  WorkspaceId,
  collabDocumentName,
  parseCollabDocumentName,
  utf8Bytes,
  type CollabRejection,
  type CollabStoredMessage,
  type DocOperationError,
  type DocOperationId,
  type DocUndoPayload,
  type RestoreDocVersionPayload,
} from '@physalis/contracts';
import {
  locateRestoreHunks,
  planSessionRevert,
  revertOperationsOf,
  type BlockDiffHunk,
  type CollabDocKey,
  type CollabOperationContent,
  type CollabPendingOperation,
  type CollabStore,
  type SessionTextVersion,
} from '@physalis/core';
import { slateNodesToInsertDelta } from '@slate-yjs/core';
import { ElementApi, type Value } from 'platejs';
import { WebSocketServer } from 'ws';
import * as Y from 'yjs';
import { z } from 'zod';
import { errorTypeOf, type CollabLog } from './log.ts';
import { createConnectionCounter } from './metrics.ts';
import { blockIdProblems, repairBlockIds } from './block-ids.ts';
import {
  editBlocks,
  liveFingerprints,
  markdownAfterReplace,
  markdownAfterRestoreHunks,
  markdownAfterRevert,
  replaceValue,
  resolveDocEditMarkdown,
  restoreHunks,
  revertSteps,
  versionContentOf,
  type RevertStepValue,
} from './doc-diff.ts';
import { appendBlocks, appendValue, markdownAfterAppend, markdownToValue, projectDocument, readValue, SERIALIZER_VERSION, type DocProjection } from './projections.ts';
import { COLLAB_PATH, HEALTH_PATH, originAllowed, pathnameOf, sessionTokenFrom } from './request.ts';
import { SCHEMA_MIGRATION_ORIGIN, upgradeDocument } from './schema-migrations.ts';
import { SHARED_TYPE } from './schema.ts';

export const COLLAB_CLOSE_CODE = 4400;
export const MAX_DEBOUNCE_MS = 10_000;
export const SWEEP_EVERY_MS = 30_000;
export const UPGRADE_BATCH = 50;
const MAX_PAYLOAD_BYTES = DOC_STATE_MAX_BYTES + 1_048_576;

export class CollabRejectionError extends Error {
  override readonly name = 'CollabRejectionError';
  readonly reason: CollabRejection;

  constructor(reason: CollabRejection) {
    super('');
    this.reason = reason;
  }
}

export class SessionEndedError extends CollabRejectionError {
  readonly code = COLLAB_CLOSE_CODE;

  constructor() {
    super('forbidden');
  }
}

export class CollabUnavailableError extends Error {
  override readonly name = 'CollabUnavailableError';
  readonly reason = COLLAB_UNAVAILABLE_REASON;

  constructor() {
    super('');
  }
}

export class OperationNotStoredError extends Error {
  override readonly name = 'OperationNotStoredError';

  constructor() {
    super('the applied operation was not stored');
  }
}

const ConnectionContext = z.object({ workspaceId: WorkspaceId, docItemId: DocId });
const BrowserContext = ConnectionContext.extend({ sessionToken: z.string(), actorId: ActorId });

type DirectConnection = Awaited<ReturnType<Hocuspocus['openDirectConnection']>>;

interface StoredMark {
  readonly snapshot: string;
  readonly storedAt: string | null;
}

function snapshotOf(document: Y.Doc): string {
  return Buffer.from(Y.encodeSnapshot(Y.snapshot(document))).toString('base64');
}

function storedMessage(mark: StoredMark): string {
  const message: CollabStoredMessage = { type: COLLAB_STORED_TYPE, snapshot: mark.snapshot, storedAt: mark.storedAt };
  return JSON.stringify(message);
}

interface DocState {
  readonly key: CollabDocKey;
  readonly document: Document;
  readonly applied: Map<DocOperationId, CollabOperationContent>;
  readonly authors: Map<ActorId, number>;
  changes: number;
  storedChanges: number;
  stored: StoredMark;
  rejected: CollabRejection | null;
  readonly schemaVersion: number;
  lastActivity: number;
}

interface Keeper {
  readonly connection: Promise<DirectConnection>;
  resident: boolean;
  borrowed: number;
}

const LoadedState = z.custom<DocState>((value) => value !== undefined);

export type OperationOutcome = { readonly kind: 'applied' } | { readonly kind: 'failed'; readonly code: DocOperationError };

export interface CollabServerOptions {
  readonly store: CollabStore;
  readonly allowedOrigins: readonly string[];
  readonly debounceMs: number;
  readonly idleUnloadMs: number;
  readonly health: () => Promise<boolean>;
  readonly now?: () => number;
  readonly sweepEveryMs?: number;
  readonly log: CollabLog;
}

export interface CollabServer {
  readonly hocuspocus: Hocuspocus;
  listen(port: number, host: string): Promise<number>;
  keep(doc: CollabDocKey): Promise<DirectConnection>;
  applyOperation(doc: CollabDocKey, operation: CollabPendingOperation): Promise<OperationOutcome>;
  closeDoc(doc: CollabDocKey): Promise<void>;
  sweep(): Promise<void>;
  republishStale(): Promise<void>;
  upgradeStale(): Promise<void>;
  close(timeoutMs: number): Promise<void>;
}

function rejectionOf(state: DocState): CollabRejection | null {
  return state.rejected;
}

function operationErrorFor(rejection: CollabRejection): DocOperationError {
  return rejection === 'too_big' ? 'too_big' : 'doc_not_found';
}

interface PreparedOperation {
  readonly kind: 'ready';
  readonly check: (document: Y.Doc) => DocOperationError | null;
  readonly apply: (document: Y.Doc) => void;
}

function versionValue(blocks: readonly unknown[], schemaVersion: number): Value {
  const value = blocks.filter((block) => ElementApi.isElement(block));
  if (schemaVersion >= DOC_EDITOR_SCHEMA_VERSION) return value;
  const copy = new Y.Doc();
  try {
    copy.get(SHARED_TYPE, Y.XmlText).applyDelta(slateNodesToInsertDelta(value));
    upgradeDocument(copy, schemaVersion);
    return readValue(copy);
  } finally {
    copy.destroy();
  }
}

function refuseUpgrade(socket: Duplex, status: 403 | 404): void {
  const text = status === 403 ? 'Forbidden' : 'Not Found';
  socket.end(`HTTP/1.1 ${String(status)} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export function createCollabServer(options: CollabServerOptions): CollabServer {
  const { store, log } = options;
  const now = options.now ?? Date.now;
  const states = new Map<string, DocState>();
  const keepers = new Map<string, Keeper>();
  const connections = createConnectionCounter();
  const logFailure =
    (message: string) =>
    (error: unknown): void => {
      log.error({ error_type: errorTypeOf(error) }, message);
    };

  async function publish(key: CollabDocKey, revision: number, projection: DocProjection): Promise<void> {
    try {
      await store.publishProjection({ ...key, revision, projectionMd: projection.markdown, blocksJson: projection.blocks, serializerVersion: SERIALIZER_VERSION });
    } catch (error) {
      logFailure('projection publish failed')(error);
    }
  }

  async function failOperations(state: DocState, ids: readonly DocOperationId[], code: DocOperationError): Promise<void> {
    for (const operationId of ids) {
      state.applied.delete(operationId);
      try {
        await store.failOperation({ ...state.key, operationId, code });
      } catch (error) {
        logFailure('operation failure was not stored')(error);
      }
    }
  }

  async function release(name: string): Promise<void> {
    const keeper = keepers.get(name);
    if (keeper === undefined) return;
    keepers.delete(name);
    const connection = await keeper.connection;
    await connection.disconnect();
  }

  async function reject(name: string, state: DocState, reason: CollabRejection, applied: readonly DocOperationId[]): Promise<void> {
    state.rejected = reason;
    log.warn({ reason }, 'doc refused after it was opened');
    await failOperations(state, applied, operationErrorFor(reason));
    for (const connection of state.document.getConnections()) connection.close({ code: COLLAB_CLOSE_CODE, reason });
    void release(name).catch(logFailure('refused doc was not released'));
  }

  async function onAuthenticate(data: onAuthenticatePayload): Promise<{ actorId: string; sessionToken: string } & CollabDocKey> {
    const doc = parseCollabDocumentName(data.documentName);
    if (doc === null || data.documentName !== collabDocumentName(doc.workspaceId, doc.docId).toLowerCase()) throw new CollabRejectionError('forbidden');
    if (data.requestParameters.get('schema') !== String(DOC_EDITOR_SCHEMA_VERSION)) throw new CollabRejectionError('schema_outdated');
    const sessionToken = sessionTokenFrom(data.requestHeaders.cookie);
    if (sessionToken === null) throw new CollabRejectionError('forbidden');
    const key = { workspaceId: doc.workspaceId, docItemId: doc.docId };
    let grant;
    try {
      grant = await store.authorize({ ...key, sessionToken, now: new Date(now()) });
    } catch (error) {
      logFailure('doc authentication failed')(error);
      throw new CollabUnavailableError();
    }
    if (grant === null) throw new CollabRejectionError('forbidden');
    if (grant.schemaVersion > DOC_EDITOR_SCHEMA_VERSION) throw new CollabRejectionError('schema_unsupported');
    if (states.get(data.documentName)?.rejected === 'too_big') throw new CollabRejectionError('too_big');
    return { actorId: grant.actorId, sessionToken, ...key };
  }

  async function beforeHandleMessage(data: beforeHandleMessagePayload): Promise<void> {
    const context = BrowserContext.parse(data.context);
    const grant = await store.authorize({ workspaceId: context.workspaceId, docItemId: context.docItemId, sessionToken: context.sessionToken, now: new Date(now()) });
    if (grant === null) throw new SessionEndedError();
  }

  async function upgradeOnLoad(key: CollabDocKey, document: Document, schemaVersion: number): Promise<{ schemaVersion: number; storedAt: string | null }> {
    const current = schemaVersion >= DOC_EDITOR_SCHEMA_VERSION;
    if (current && blockIdProblems(readValue(document)).length === 0) return { schemaVersion, storedAt: null };
    const copy = new Y.Doc();
    try {
      Y.applyUpdate(copy, Y.encodeStateAsUpdate(document));
      if (current) repairBlockIds(copy, SCHEMA_MIGRATION_ORIGIN);
      else upgradeDocument(copy, schemaVersion);
      const state = Y.encodeStateAsUpdate(copy);
      const projection = projectDocument(copy);
      const content = versionContentOf(copy);
      const result = await store.store({
        ...key,
        state,
        projectionMd: projection.markdown,
        appliedOperationIds: [],
        schemaVersion: DOC_EDITOR_SCHEMA_VERSION,
        blocks: content.blocks,
        digest: content.digest,
        serializerVersion: SERIALIZER_VERSION,
        authors: [],
        operationContents: [],
      });
      if (result.kind === 'not_found') throw new CollabRejectionError('forbidden');
      if (result.kind === 'too_big') {
        log.warn({ schema_version: schemaVersion, state_bytes: state.byteLength }, 'schema upgrade would exceed the limit; the doc opens without upgrading');
        return { schemaVersion, storedAt: null };
      }
      Y.applyUpdate(document, state, SCHEMA_MIGRATION_ORIGIN);
      if (current) log.warn({ schema_version: schemaVersion }, 'block id repaired on load');
      else log.info({ schema_version: schemaVersion, schema_version_to: DOC_EDITOR_SCHEMA_VERSION }, 'doc upgraded to a newer schema version');
      if (result.changed) await publish(key, result.revision, projection);
      return { schemaVersion: DOC_EDITOR_SCHEMA_VERSION, storedAt: new Date(now()).toISOString() };
    } finally {
      copy.destroy();
    }
  }

  async function onLoadDocument(data: { documentName: string; document: Document; context: unknown }): Promise<void> {
    const key = ConnectionContext.parse(data.context);
    try {
      const loaded = await store.load(key);
      if (loaded === null) throw new CollabRejectionError('forbidden');
      if (loaded.schemaVersion > DOC_EDITOR_SCHEMA_VERSION) throw new CollabRejectionError('schema_unsupported');
      let version: { schemaVersion: number; storedAt: string | null } = { schemaVersion: DOC_EDITOR_SCHEMA_VERSION, storedAt: null };
      if (loaded.state === null) {
        appendValue(data.document, markdownToValue(loaded.projectionMd));
        await store.materialize({ ...key, state: Y.encodeStateAsUpdate(data.document), schemaVersion: DOC_EDITOR_SCHEMA_VERSION });
      } else {
        Y.applyUpdate(data.document, loaded.state);
        version = await upgradeOnLoad(key, data.document, loaded.schemaVersion);
      }
      if (!loaded.hasVersions) {
        const baseline = await store.storeBaseline({ ...key, ...versionContentOf(data.document), schemaVersion: version.schemaVersion, serializerVersion: SERIALIZER_VERSION });
        if (baseline === 'not_found') throw new CollabRejectionError('forbidden');
      }
      const stored = { snapshot: snapshotOf(data.document), storedAt: version.storedAt };
      states.set(data.documentName, {
        key,
        document: data.document,
        applied: new Map(),
        authors: new Map(),
        changes: 0,
        storedChanges: 0,
        stored,
        rejected: null,
        schemaVersion: version.schemaVersion,
        lastActivity: now(),
      });
    } catch (error) {
      if (error instanceof CollabRejectionError) throw error;
      logFailure('doc load failed')(error);
      throw new CollabUnavailableError();
    }
  }

  async function onStoreDocument(data: onStoreDocumentPayload): Promise<void> {
    const state = states.get(data.documentName);
    if (state === undefined || state.rejected !== null) return;
    if (state.changes === state.storedChanges && state.applied.size === 0) return;
    const changes = state.changes;
    const contents = [...state.applied.values()];
    const applied = contents.map((content) => content.operationId);
    const authors = [...state.authors.keys()];
    const binary = Y.encodeStateAsUpdate(data.document);
    const snapshot = snapshotOf(data.document);
    const content = versionContentOf(data.document);
    const projection = { markdown: content.projectionMd, blocks: content.blocks };
    try {
      const result = await store.store({
        ...state.key,
        state: binary,
        projectionMd: projection.markdown,
        appliedOperationIds: applied,
        schemaVersion: state.schemaVersion,
        blocks: content.blocks,
        digest: content.digest,
        serializerVersion: SERIALIZER_VERSION,
        authors,
        operationContents: contents,
      });
      if (result.kind !== 'stored') {
        await reject(data.documentName, state, result.kind === 'too_big' ? 'too_big' : 'forbidden', applied);
        return;
      }
      state.storedChanges = changes;
      for (const id of applied) state.applied.delete(id);
      for (const [author, latest] of state.authors) if (latest <= changes) state.authors.delete(author);
      state.stored = { snapshot, storedAt: new Date(now()).toISOString() };
      data.document.broadcastStateless(storedMessage(state.stored));
      if (result.changed) await publish(state.key, result.revision, projection);
    } catch (error) {
      logFailure('doc write failed')(error);
    }
  }

  function touch(name: string): void {
    const state = states.get(name);
    if (state !== undefined) state.lastActivity = now();
  }

  function keeperOf(name: string, key: CollabDocKey): Keeper {
    const existing = keepers.get(name);
    if (existing !== undefined) return existing;
    const keeper: Keeper = { connection: hocuspocus.openDirectConnection(name, key), resident: false, borrowed: 0 };
    keepers.set(name, keeper);
    void keeper.connection.catch(() => keepers.delete(name));
    return keeper;
  }

  function keepByName(name: string, key: CollabDocKey): Promise<DirectConnection> {
    const keeper = keeperOf(name, key);
    keeper.resident = true;
    return keeper.connection;
  }

  let closing = false;
  let inFlight: Promise<void> = Promise.resolve();
  const isClosing = (): boolean => closing;

  async function upgradeOne(key: CollabDocKey): Promise<void> {
    const name = collabDocumentName(key.workspaceId, key.docItemId);
    const keeper = keeperOf(name, key);
    keeper.borrowed += 1;
    try {
      await keeper.connection;
    } catch (error) {
      log.warn({ error_type: errorTypeOf(error) }, 'doc was not upgraded to the newer schema version in the sweep');
    } finally {
      keeper.borrowed -= 1;
      if (keeper.borrowed === 0 && !keeper.resident && keepers.get(name) === keeper) await release(name);
    }
  }

  async function prepareOperation(doc: CollabDocKey, state: DocState, operation: CollabPendingOperation): Promise<PreparedOperation | { readonly kind: 'failed'; readonly code: DocOperationError }> {
    switch (operation.kind) {
      case 'append': {
        let value: Value;
        try {
          value = appendBlocks(operation.contentMd);
        } catch {
          return { kind: 'failed', code: 'invalid_content' };
        }
        if (utf8Bytes(markdownAfterAppend(state.document, value)) > DOC_MAX_BYTES) return { kind: 'failed', code: 'too_big' };
        return { kind: 'ready', check: () => null, apply: (document) => { appendValue(document, value); } };
      }
      case 'edit': {
        const liveMd = projectDocument(state.document).markdown;
        const resolved = resolveDocEditMarkdown(liveMd, operation.payload);
        if (!resolved.ok) return { kind: 'failed', code: resolved.code };
        let nextValue: Value;
        try {
          nextValue = editBlocks(resolved.markdown);
        } catch {
          return { kind: 'failed', code: 'invalid_content' };
        }
        if (utf8Bytes(markdownAfterReplace(state.document, nextValue)) > DOC_MAX_BYTES) return { kind: 'failed', code: 'too_big' };
        return { kind: 'ready', check: () => null, apply: (document) => { replaceValue(document, nextValue); } };
      }
      case 'restore':
        return prepareRestore(doc, operation.payload);
      case 'undo':
        return prepareUndo(doc, state, operation.id, operation.payload);
      case 'unsupported':
        return { kind: 'failed', code: 'apply_failed' };
    }
  }

  async function prepareRestore(doc: CollabDocKey, payload: RestoreDocVersionPayload): Promise<PreparedOperation | { readonly kind: 'failed'; readonly code: DocOperationError }> {
    const version = await store.readVersion({ ...doc, versionId: payload.versionId });
    if (version === null || version.schemaVersion > DOC_EDITOR_SCHEMA_VERSION) return { kind: 'failed', code: 'apply_failed' };
    const value = versionValue(version.blocks, version.schemaVersion);
    const hunks = payload.hunks;
    if (hunks === null) {
      return {
        kind: 'ready',
        check: (document) => (utf8Bytes(markdownAfterReplace(document, value, { restoreMentions: false })) > DOC_MAX_BYTES ? 'too_big' : null),
        apply: (document) => { replaceValue(document, value, { restoreMentions: false }); },
      };
    }
    let located: readonly BlockDiffHunk[] = [];
    return {
      kind: 'ready',
      check: (document) => {
        const found = locateRestoreHunks(liveFingerprints(document), payload.baseContentHash, hunks);
        if (found === null) return 'changed_after';
        located = found;
        return utf8Bytes(markdownAfterRestoreHunks(document, value, found)) > DOC_MAX_BYTES ? 'too_big' : null;
      },
      apply: (document) => { restoreHunks(document, value, located); },
    };
  }

  async function prepareUndo(doc: CollabDocKey, state: DocState, operationId: DocOperationId, payload: DocUndoPayload): Promise<PreparedOperation | { readonly kind: 'failed'; readonly code: DocOperationError }> {
    const operations = revertOperationsOf(
      'sessionId' in payload
        ? await store.readSessionTextVersions({ ...doc, sessionId: payload.sessionId, createdBefore: operationId })
        : await store.readOperationTextVersions({ ...doc, operationId: payload.operationId }),
    );
    const values = new Map<string, Value>();
    for (const step of planSessionRevert(liveFingerprints(state.document), operations).steps) {
      const value = await readSourceValue(doc, step.operation.source);
      if (value === null) return { kind: 'failed', code: 'apply_failed' };
      values.set(step.operation.operationId, value);
    }
    let steps: readonly RevertStepValue[] = [];
    return {
      kind: 'ready',
      check: (document) => {
        const plan = planSessionRevert(liveFingerprints(document), operations);
        const planned: RevertStepValue[] = [];
        for (const step of plan.steps) {
          const value = values.get(step.operation.operationId);
          if (value === undefined) return 'apply_failed';
          planned.push({ hunks: step.hunks, fingerprints: step.fingerprints, value });
        }
        const markdown = markdownAfterRevert(document, planned);
        if (markdown === null) return 'apply_failed';
        steps = planned;
        return utf8Bytes(markdown) > DOC_MAX_BYTES ? 'too_big' : null;
      },
      apply: (document) => {
        revertSteps(document, steps);
      },
    };
  }

  async function readSourceValue(doc: CollabDocKey, source: SessionTextVersion): Promise<Value | null> {
    const version = await store.readVersion({ ...doc, versionId: source.versionId });
    if (version === null || version.schemaVersion > DOC_EDITOR_SCHEMA_VERSION) return null;
    return versionValue(version.blocks, version.schemaVersion);
  }

  const hocuspocus = new Hocuspocus({
    name: 'physalis-collab',
    quiet: true,
    debounce: options.debounceMs,
    maxDebounce: MAX_DEBOUNCE_MS,
    unloadImmediately: false,
    onAuthenticate,
    beforeHandleMessage,
    onLoadDocument,
    onStoreDocument,
    onChange: async (data) => {
      const state = states.get(data.documentName);
      if (state !== undefined) {
        state.changes += 1;
        state.lastActivity = now();
        const browser = BrowserContext.safeParse(data.context);
        if (browser.success) state.authors.set(browser.data.actorId, state.changes);
      }
      return Promise.resolve();
    },
    connected: async (data) => {
      connections.opened(data.socketId, data.documentName);
      touch(data.documentName);
      data.connection.sendStateless(storedMessage(LoadedState.parse(states.get(data.documentName)).stored));
      const key = ConnectionContext.parse(data.context);
      void keepByName(data.documentName, { workspaceId: key.workspaceId, docItemId: key.docItemId });
      return Promise.resolve();
    },
    onDisconnect: async (data) => {
      connections.closed(data.socketId, data.documentName);
      touch(data.documentName);
      return Promise.resolve();
    },
    afterUnloadDocument: async (data) => {
      states.delete(data.documentName);
      keepers.delete(data.documentName);
      return Promise.resolve();
    },
  });

  const webSocketServer = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });
  const httpServer: HttpServer = createServer((request, response) => {
    if (request.method === 'GET' && pathnameOf(String(request.url)) === HEALTH_PATH) {
      void Promise.all([store.health(), options.health()]).then(([database, runtime]) => {
        const ok = database && runtime;
        response.writeHead(ok ? 200 : 503, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ status: ok ? 'ok' : 'unavailable' }));
      });
      return;
    }
    response.writeHead(404).end();
  });
  httpServer.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (pathnameOf(String(request.url)) !== COLLAB_PATH) {
      refuseUpgrade(socket, 404);
      return;
    }
    if (!originAllowed(request.headers.origin, options.allowedOrigins)) {
      refuseUpgrade(socket, 403);
      return;
    }
    webSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
      hocuspocus.handleConnection(webSocket, request);
    });
  });

  const sweepTimer = setInterval(() => {
    void server.sweep();
  }, options.sweepEveryMs ?? SWEEP_EVERY_MS);
  sweepTimer.unref();

  const server: CollabServer = {
    hocuspocus,

    listen: (port, host) =>
      new Promise((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(port, host, () => {
          httpServer.off('error', reject);
          resolve(z.object({ port: z.int() }).parse(httpServer.address()).port);
        });
      }),

    keep: (doc) => keepByName(collabDocumentName(doc.workspaceId, doc.docItemId), doc),

    applyOperation: async (doc, operation) => {
      let keeper: DirectConnection;
      try {
        keeper = await server.keep(doc);
      } catch (error) {
        if (error instanceof CollabRejectionError && error.reason === 'schema_unsupported') {
          const loaded = await store.load(doc);
          log.warn({ schema_version: loaded?.schemaVersion ?? null, schema_version_supported: DOC_EDITOR_SCHEMA_VERSION }, 'operation on a doc with a newer schema');
          return { kind: 'failed', code: 'apply_failed' };
        }
        if (error instanceof CollabRejectionError) return { kind: 'failed', code: 'doc_not_found' };
        throw error;
      }
      const state = states.get(collabDocumentName(doc.workspaceId, doc.docItemId));
      if (state === undefined) return { kind: 'failed', code: 'doc_not_found' };
      const before = rejectionOf(state);
      if (before !== null) {
        await release(collabDocumentName(doc.workspaceId, doc.docItemId));
        return { kind: 'failed', code: operationErrorFor(before) };
      }
      state.lastActivity = now();
      if (!state.applied.has(operation.id)) {
        const prepared = await prepareOperation(doc, state, operation);
        if (prepared.kind === 'failed') return prepared;
        const outcome: { failed: DocOperationError | null } = { failed: null };
        await keeper.transact((document) => {
          const refused = prepared.check(document);
          if (refused !== null) {
            outcome.failed = refused;
            return;
          }
          const before = versionContentOf(document);
          const authorsBefore = [...state.authors.keys()];
          state.authors.clear();
          prepared.apply(document);
          state.applied.set(operation.id, { operationId: operation.id, before, authorsBefore, after: versionContentOf(document) });
        });
        if (outcome.failed !== null) return { kind: 'failed', code: outcome.failed };
      } else {
        await keeper.transact(() => undefined);
      }
      if (state.applied.has(operation.id)) throw new OperationNotStoredError();
      const rejection = rejectionOf(state);
      if (rejection !== null) return { kind: 'failed', code: operationErrorFor(rejection) };
      return { kind: 'applied' };
    },

    closeDoc: async (doc) => {
      const name = collabDocumentName(doc.workspaceId, doc.docItemId);
      const state = states.get(name);
      if (state === undefined || state.rejected !== null) return;
      await reject(name, state, 'forbidden', [...state.applied.keys()]);
    },

    sweep: async () => {
      const at = now();
      for (const [name, state] of states) {
        const idle = state.document.getConnections().length === 0 && at - state.lastActivity >= options.idleUnloadMs;
        if (idle) await release(name);
      }
    },

    republishStale: async () => {
      for (const key of await store.staleProjections()) {
        const loaded = await store.load(key);
        if (loaded === null || loaded.state === null) continue;
        const doc = new Y.Doc();
        try {
          Y.applyUpdate(doc, loaded.state);
          await publish(key, loaded.revision, projectDocument(doc));
        } finally {
          doc.destroy();
        }
      }
    },

    upgradeStale: async () => {
      let after: CollabDocKey | null = null;
      while (!isClosing()) {
        let batch: readonly CollabDocKey[];
        try {
          batch = await store.staleSchemas({ schemaVersion: DOC_EDITOR_SCHEMA_VERSION, after, limit: UPGRADE_BATCH });
        } catch (error) {
          logFailure('schema sweep could not read the docs')(error);
          return;
        }
        if (batch.length === 0) return;
        for (const key of batch) {
          if (isClosing()) return;
          const upgrading = upgradeOne(key);
          inFlight = upgrading;
          await upgrading;
          after = key;
        }
      }
    },

    close: async (timeoutMs) => {
      closing = true;
      await inFlight;
      clearInterval(sweepTimer);
      const httpClosed = new Promise<void>((resolve) => {
        httpServer.close(() => {
          resolve();
        });
      });
      hocuspocus.closeConnections();
      for (const name of [...keepers.keys()]) await release(name);
      const deadline = Date.now() + timeoutMs;
      while (hocuspocus.getDocumentsCount() > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
      for (const client of webSocketServer.clients) client.terminate();
      webSocketServer.close();
      await httpClosed;
    },
  };
  return server;
}
