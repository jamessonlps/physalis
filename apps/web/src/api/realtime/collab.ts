import { COLLAB_UNAVAILABLE_REASON, CollabRejection, DOC_EDITOR_SCHEMA_VERSION, parseCollabStoredMessage } from '@physalis/contracts';
import type { DocBlockLockReason, DocBlockStatus, DocPeer } from '@physalis/ui';
import * as Y from 'yjs';

import { peersFromAwareness, samePeers, type AwarenessState, type PresenceIdentity } from './collab-presence';
import type { PooledDocSession } from './doc-session-pool';

export const COLLAB_CLOSE_CODE = 4400;

export const STORED_INVALIDATION_INTERVAL_MS = 5000;

export const COLLAB_RETRY_FIRST_MS = 1000;
export const COLLAB_RETRY_MAX_MS = 30_000;

export function collabRetryDelay(attempt: number): number {
  return Math.min(COLLAB_RETRY_FIRST_MS * 2 ** attempt, COLLAB_RETRY_MAX_MS);
}

export function collabUrl(location: { protocol: string; host: string }): string {
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${location.host}/collab?schema=${String(DOC_EDITOR_SCHEMA_VERSION)}`;
}

export function lockOf(reason: string): DocBlockLockReason {
  const known = CollabRejection.safeParse(reason);
  return known.success ? known.data : 'forbidden';
}

export interface DocSessionState extends DocBlockStatus {
  lock: DocBlockLockReason | null;
  peers: DocPeer[];
}

export interface CollabTransportEvents {
  onStatus(status: DocBlockStatus['connection']): void;
  onSynced(): void;
  onAuthenticationFailed(reason: string): void;
  onClose(event: { code: number; reason: string }): void;
  onStateless(payload: string): void;
  onPeers(states: readonly AwarenessState[]): void;
}

export interface CollabTransport {
  stop(): void;
  publishIdentity(identity: PresenceIdentity | null): void;
  destroy(): void;
  readonly origin: unknown;
}

export interface DocSessionOptions {
  doc: Y.Doc;
  connect(events: CollabTransportEvents): CollabTransport;
  onStored(): void;
  identity?: PresenceIdentity | null;
  now?: () => number;
  covers?: (stored: Y.Snapshot, doc: Y.Doc) => boolean;
  retryDelay?: (attempt: number) => number;
}

export interface DocSession {
  snapshot: () => DocSessionState;
  subscribe: (listener: () => void) => () => void;
  publishIdentity: (identity: PresenceIdentity | null) => void;
  hasLocalChanges: () => boolean;
  watch: (listener: () => void) => () => void;
  destroy: () => void;
}

function sameIdentity(a: PresenceIdentity | null, b: PresenceIdentity | null): boolean {
  return a === null || b === null ? a === b : a.id === b.id && a.name === b.name;
}

function coversByDefault(stored: Y.Snapshot, doc: Y.Doc): boolean {
  return Y.equalSnapshots(stored, Y.snapshot(doc));
}

interface Confirmed {
  snapshot: Y.Snapshot;
  storedAt: string | null;
}

function decodeSnapshot(base64: string): Y.Snapshot | null {
  try {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    return Y.decodeSnapshot(bytes);
  } catch {
    return null;
  }
}

export function openDocSession(options: DocSessionOptions): DocSession {
  const { doc } = options;
  const now = options.now ?? Date.now;
  const covers = options.covers ?? coversByDefault;
  const listeners = new Set<() => void>();
  const watchers = new Set<() => void>();
  let localChanges = false;
  let identity = options.identity ?? null;
  let lastStates: readonly AwarenessState[] = [];
  let state: DocSessionState = { connection: 'connecting', synced: false, saved: false, savedAt: null, lock: null, peers: [] };
  let confirmed: Confirmed | null = null;
  let destroyed = false;
  let evaluating = false;
  let lastInvalidation = Number.NEGATIVE_INFINITY;
  let invalidationTimer: ReturnType<typeof setTimeout> | null = null;

  function update(changes: Partial<DocSessionState>): void {
    const next = { ...state, ...changes };
    if (
      next.connection === state.connection &&
      next.synced === state.synced &&
      next.saved === state.saved &&
      next.savedAt === state.savedAt &&
      next.lock === state.lock &&
      samePeers(next.peers, state.peers)
    ) {
      return;
    }
    const lockChanged = next.lock !== state.lock;
    state = next;
    for (const listener of [...listeners]) listener();
    if (lockChanged) notifyWatchers();
  }

  function notifyWatchers(): void {
    for (const watcher of [...watchers]) watcher();
  }

  function setLocalChanges(next: boolean): void {
    if (next === localChanges) return;
    localChanges = next;
    notifyWatchers();
  }

  function evaluateSoon(): void {
    if (evaluating) return;
    evaluating = true;
    queueMicrotask(() => {
      evaluating = false;
      if (destroyed) return;
      const saved = confirmed !== null && covers(confirmed.snapshot, doc);
      update({ saved, savedAt: confirmed?.storedAt ?? null });
      if (saved) setLocalChanges(false);
    });
  }

  function invalidate(): void {
    lastInvalidation = now();
    options.onStored();
  }

  function stored(): void {
    if (invalidationTimer !== null) return;
    const wait = lastInvalidation + STORED_INVALIDATION_INTERVAL_MS - now();
    if (wait <= 0) {
      invalidate();
      return;
    }
    invalidationTimer = setTimeout(() => {
      invalidationTimer = null;
      invalidate();
    }, wait);
  }

  let transport: CollabTransport | null = null;
  const pending: { stopAfterConnect: boolean } = { stopAfterConnect: false };
  const stopRequested = (): boolean => pending.stopAfterConnect;
  const lock = (reason: string): void => {
    update({ lock: lockOf(reason) });
    if (transport === null) pending.stopAfterConnect = true;
    else transport.stop();
  };

  const retryDelay = options.retryDelay ?? collabRetryDelay;
  let attempts = 0;
  let retrying = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;

  function scheduleRetry(): void {
    if (destroyed || state.lock !== null || retryTimer !== null) return;
    retrying = true;
    update({ connection: 'connecting', peers: [] });
    lastStates = [];
    retryTimer = setTimeout(() => {
      retryTimer = null;
      const previous = transport;
      transport = null;
      previous?.destroy();
      open();
    }, retryDelay(attempts));
    attempts += 1;
  }

  function open(): void {
    generation += 1;
    const mine = generation;
    const live = (): boolean => mine === generation && !destroyed;
    pending.stopAfterConnect = false;
    const opened = options.connect({
      onStatus: (connection) => {
        if (!live()) return;
        if (connection === 'disconnected') lastStates = [];
        const shown = retrying ? 'connecting' : connection;
        update(connection === 'disconnected' ? { connection: shown, peers: [] } : { connection: shown });
      },
      onSynced: () => {
        if (!live()) return;
        attempts = 0;
        retrying = false;
        update({ synced: true, connection: 'connected' });
      },
      onAuthenticationFailed: (reason) => {
        if (!live()) return;
        if (reason === COLLAB_UNAVAILABLE_REASON) scheduleRetry();
        else lock(reason);
      },
      onClose: (event) => {
        if (!live()) return;
        if (event.code === COLLAB_CLOSE_CODE || CollabRejection.safeParse(event.reason).success) lock(event.reason);
      },
      onStateless: (payload) => {
        if (!live()) return;
        const message = parseCollabStoredMessage(payload);
        if (message === null) return;
        const snapshot = decodeSnapshot(message.snapshot);
        if (snapshot === null) return;
        confirmed = { snapshot, storedAt: message.storedAt };
        evaluateSoon();
        if (message.storedAt !== null) stored();
      },
      onPeers: (states) => {
        if (!live()) return;
        lastStates = states;
        update({ peers: peersFromAwareness(states, doc.clientID, identity?.id ?? null) });
      },
    });
    transport = opened;
    if (stopRequested()) opened.stop();
    else if (identity !== null) opened.publishIdentity(identity);
  }

  open();

  const onDocUpdate = (_update: Uint8Array, origin: unknown): void => {
    if (origin !== transport?.origin) setLocalChanges(true);
    if (state.saved) update({ saved: false });
    evaluateSoon();
  };
  doc.on('update', onDocUpdate);

  return {
    snapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publishIdentity: (next) => {
      if (destroyed || sameIdentity(identity, next)) return;
      identity = next;
      if (state.lock === null) transport?.publishIdentity(next);
      update({ peers: peersFromAwareness(lastStates, doc.clientID, identity?.id ?? null) });
    },
    hasLocalChanges: () => localChanges,
    watch: (watcher) => {
      watchers.add(watcher);
      return () => {
        watchers.delete(watcher);
      };
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      doc.off('update', onDocUpdate);
      listeners.clear();
      watchers.clear();
      state = { ...state, peers: [] };
      if (invalidationTimer !== null) clearTimeout(invalidationTimer);
      invalidationTimer = null;
      if (retryTimer !== null) clearTimeout(retryTimer);
      retryTimer = null;
      transport?.destroy();
    },
  };
}

export interface DocEditorSession extends PooledDocSession {
  readonly doc: Y.Doc;
  readonly session: DocSession;
}

export function openDocEditorSession(options: DocSessionOptions): DocEditorSession {
  const session = openDocSession(options);
  let closed = false;
  return {
    doc: options.doc,
    session,
    hasLocalChanges: session.hasLocalChanges,
    isLocked: () => session.snapshot().lock !== null,
    watch: session.watch,
    destroy: () => {
      if (closed) return;
      closed = true;
      session.destroy();
      options.doc.destroy();
    },
  };
}
