import { COLLAB_STORED_TYPE } from '@physalis/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { openDocEditorSession, type CollabTransport, type CollabTransportEvents, type DocEditorSession } from './collab';
import { createDocSessionPool, type UnloadEvent, type UnloadTarget } from './doc-session-pool';

function fakeTransport() {
  const calls = { opened: 0, destroy: 0 };
  let events: CollabTransportEvents | null = null;
  const origin = Symbol('provider');
  const transport: CollabTransport = {
    origin,
    stop: () => undefined,
    publishIdentity: () => undefined,
    destroy: () => {
      calls.destroy += 1;
    },
  };
  return {
    calls,
    origin,
    connect: (next: CollabTransportEvents) => {
      calls.opened += 1;
      events = next;
      return transport;
    },
    emit(): CollabTransportEvents {
      if (events === null) throw new Error('the transport is not open yet');
      return events;
    },
  };
}

type FakeTransport = ReturnType<typeof fakeTransport>;

function fakeUnloadTarget() {
  const listeners = new Set<(event: UnloadEvent) => void>();
  const target: UnloadTarget = {
    addEventListener: (_type, listener) => {
      listeners.add(listener);
    },
    removeEventListener: (_type, listener) => {
      listeners.delete(listener);
    },
  };
  return {
    target,
    listeners,
    fire(): number {
      let prevented = 0;
      for (const listener of [...listeners]) listener({ preventDefault: () => (prevented += 1) });
      return prevented;
    },
  };
}

function storedPayload(doc: Y.Doc): string {
  const snapshot = Buffer.from(Y.encodeSnapshot(Y.snapshot(doc))).toString('base64');
  return JSON.stringify({ type: COLLAB_STORED_TYPE, snapshot, storedAt: '2026-11-21T14:32:10.000Z' });
}

const microtask = () => Promise.resolve();
const settled = async () => {
  for (let index = 0; index < 4; index += 1) await microtask();
};

const opened: DocEditorSession[] = [];

afterEach(() => {
  for (const session of opened.splice(0)) session.destroy();
  vi.unstubAllGlobals();
});

function setup() {
  const unload = fakeUnloadTarget();
  const pool = createDocSessionPool<DocEditorSession>({ unloadTarget: () => unload.target });
  const transports: FakeTransport[] = [];
  const open = (): DocEditorSession => {
    const transport = fakeTransport();
    transports.push(transport);
    const session = openDocEditorSession({ doc: new Y.Doc(), connect: transport.connect, onStored: () => undefined });
    opened.push(session);
    return session;
  };
  return { pool, open, transports, unload };
}

function typeIn(session: DocEditorSession, text = 'typed'): void {
  session.doc.getText('t').insert(0, text);
}

function fromServer(session: DocEditorSession, transport: FakeTransport): void {
  const remote = new Y.Doc();
  Y.applyUpdate(remote, Y.encodeStateAsUpdate(session.doc));
  remote.getText('t').insert(0, 'from another tab ');
  Y.applyUpdate(session.doc, Y.encodeStateAsUpdate(remote, Y.encodeStateVector(session.doc)), transport.origin);
  remote.destroy();
}

function firstTransport(transports: FakeTransport[]): FakeTransport {
  const transport = transports[0];
  if (transport === undefined) throw new Error('no open transport');
  return transport;
}

describe('[web-api:session-does-not-discard-edit] the session only closes after the server confirms what the tab edited', () => {
  it('[web-api:session-does-not-discard-edit] a local edit with the transport disconnected, followed by release, destroys nothing; reconnecting and the confirmation that covers the document destroy it', async () => {
    const { pool, open, transports } = setup();
    const session = pool.acquire('ws:doc-1', open);
    const transport = firstTransport(transports);
    transport.emit().onStatus('connected');
    transport.emit().onSynced();
    transport.emit().onStatus('disconnected');

    typeIn(session, 'deleted and rewritten');
    expect(session.hasLocalChanges()).toBe(true);
    pool.release(session);
    await settled();

    expect(transport.calls.destroy).toBe(0);
    expect(session.doc.isDestroyed).toBe(false);
    expect(session.doc.getText('t').toJSON()).toBe('deleted and rewritten');
    expect(pool.size()).toBe(1);

    transport.emit().onStatus('connected');
    const older = new Y.Doc();
    transport.emit().onStateless(storedPayload(older));
    older.destroy();
    await settled();
    expect(transport.calls.destroy).toBe(0);

    transport.emit().onStateless(storedPayload(session.doc));
    await settled();

    expect(session.hasLocalChanges()).toBe(false);
    expect(transport.calls.destroy).toBe(1);
    expect(session.doc.isDestroyed).toBe(true);
    expect(pool.size()).toBe(0);
  });

  it('[web-api:session-does-not-discard-edit] release with no local edit destroys at once (after the microtask)', async () => {
    const { pool, open, transports } = setup();
    const session = pool.acquire('ws:doc-1', open);
    const transport = firstTransport(transports);
    transport.emit().onStatus('connected');
    transport.emit().onSynced();

    pool.release(session);
    await microtask();

    expect(transport.calls.destroy).toBe(1);
    expect(session.doc.isDestroyed).toBe(true);
    expect(pool.size()).toBe(0);
    pool.release(session);
    await settled();
    expect(transport.calls.destroy).toBe(1);
  });

  it('[web-api:session-does-not-discard-edit] a lock during the wait destroys the session (nothing else will be saved)', async () => {
    const { pool, open, transports } = setup();
    const session = pool.acquire('ws:doc-1', open);
    const transport = firstTransport(transports);
    typeIn(session);
    pool.release(session);
    await settled();
    expect(transport.calls.destroy).toBe(0);

    transport.emit().onClose({ code: 4400, reason: 'too_big' });

    expect(transport.calls.destroy).toBe(1);
    expect(pool.size()).toBe(0);
  });

  it('[web-api:session-does-not-discard-edit] with the doc locked on screen, release destroys even with a pending edit', async () => {
    const { pool, open, transports } = setup();
    const session = pool.acquire('ws:doc-1', open);
    const transport = firstTransport(transports);
    typeIn(session);
    transport.emit().onAuthenticationFailed('forbidden');
    expect(transport.calls.destroy).toBe(0);

    pool.release(session);
    await microtask();

    expect(transport.calls.destroy).toBe(1);
  });

  it('[web-api:session-does-not-discard-edit] a remote-only change (with the provider’s origin) does not hold the session', async () => {
    const { pool, open, transports } = setup();
    const session = pool.acquire('ws:doc-1', open);
    const transport = firstTransport(transports);
    transport.emit().onStatus('connected');

    fromServer(session, transport);
    expect(session.doc.getText('t').toJSON()).toBe('from another tab ');
    expect(session.hasLocalChanges()).toBe(false);
    pool.release(session);
    await microtask();

    expect(transport.calls.destroy).toBe(1);
  });

  it('[web-api:session-does-not-discard-edit] the local edit made after the remote one stays pending until the confirmation that covers both', async () => {
    const { pool, open, transports } = setup();
    const session = pool.acquire('ws:doc-1', open);
    const transport = firstTransport(transports);
    typeIn(session);
    fromServer(session, transport);
    pool.release(session);
    await settled();
    expect(transport.calls.destroy).toBe(0);

    transport.emit().onStateless(storedPayload(session.doc));
    await settled();

    expect(transport.calls.destroy).toBe(1);
  });
});

describe('[web-api:session-reused] whoever comes back to the doc reuses the open session', () => {
  it('[web-api:session-reused] acquiring the same doc during the wait returns the same Y.Doc and the same session, with the tab’s edit; releasing again goes back to waiting', async () => {
    const { pool, open, transports } = setup();
    const session = pool.acquire('ws:doc-1', open);
    typeIn(session, 'not sent yet');
    pool.release(session);
    await settled();

    const again = pool.acquire('ws:doc-1', open);

    expect(again).toBe(session);
    expect(again.doc).toBe(session.doc);
    expect(again.doc.getText('t').toJSON()).toBe('not sent yet');
    expect(transports).toHaveLength(1);

    const transport = firstTransport(transports);
    transport.emit().onStateless(storedPayload(session.doc));
    await settled();
    expect(transport.calls.destroy).toBe(0);
    pool.release(again);
    await microtask();
    expect(transport.calls.destroy).toBe(1);
  });

  it('[web-api:session-reused] the StrictMode sequence (acquire, release, acquire) opens one transport only and does not close it', async () => {
    const { pool, open, transports } = setup();
    const first = pool.acquire('ws:doc-1', open);
    pool.release(first);
    const second = pool.acquire('ws:doc-1', open);
    await settled();

    expect(second).toBe(first);
    expect(transports).toHaveLength(1);
    expect(firstTransport(transports).calls.destroy).toBe(0);
    expect(first.doc.isDestroyed).toBe(false);
  });

  it('[web-api:session-reused] another doc opens a new session, with another document', () => {
    const { pool, open, transports } = setup();
    const one = pool.acquire('ws:doc-1', open);
    const other = pool.acquire('ws:doc-2', open);

    expect(other).not.toBe(one);
    expect(other.doc).not.toBe(one.doc);
    expect(transports).toHaveLength(2);
    expect(pool.size()).toBe(2);
  });

  it('[web-api:session-reused] two screens on the same doc: releasing one does not close the session; releasing the last one closes it', async () => {
    const { pool, open, transports } = setup();
    const one = pool.acquire('ws:doc-1', open);
    pool.acquire('ws:doc-1', open);

    pool.release(one);
    await settled();
    expect(firstTransport(transports).calls.destroy).toBe(0);

    pool.release(one);
    await settled();
    expect(firstTransport(transports).calls.destroy).toBe(1);
  });
});

describe('[web-api:notice-on-tab-close] closing the tab with a pending edit asks for confirmation', () => {
  it('[web-api:notice-on-tab-close] the beforeunload listener exists only with a pending local edit, calls preventDefault and goes away when the edit is confirmed', async () => {
    const { pool, open, transports, unload } = setup();
    const session = pool.acquire('ws:doc-1', open);
    const transport = firstTransport(transports);
    expect(unload.listeners.size).toBe(0);
    expect(unload.fire()).toBe(0);

    typeIn(session);
    expect(unload.listeners.size).toBe(1);
    typeIn(session, 'more');
    expect(unload.listeners.size).toBe(1);
    expect(unload.fire()).toBe(1);

    transport.emit().onStateless(storedPayload(session.doc));
    await settled();

    expect(unload.listeners.size).toBe(0);
    expect(unload.fire()).toBe(0);
  });

  it('[web-api:notice-on-tab-close] the listener goes away when the waiting session is destroyed (lock) and stays while another one still has a pending edit', async () => {
    const { pool, open, transports, unload } = setup();
    const one = pool.acquire('ws:doc-1', open);
    const other = pool.acquire('ws:doc-2', open);
    typeIn(one);
    typeIn(other);
    pool.release(one);
    await settled();
    expect(unload.listeners.size).toBe(1);

    const [first, second] = transports;
    first?.emit().onAuthenticationFailed('forbidden');
    expect(unload.listeners.size).toBe(1);

    second?.emit().onAuthenticationFailed('forbidden');
    expect(unload.listeners.size).toBe(0);
  });

  it('[web-api:notice-on-tab-close] closeAll destroys all the sessions and removes the listener', () => {
    const { pool, open, transports, unload } = setup();
    typeIn(pool.acquire('ws:doc-1', open));
    expect(unload.listeners.size).toBe(1);

    pool.closeAll();

    expect(unload.listeners.size).toBe(0);
    expect(firstTransport(transports).calls.destroy).toBe(1);
    expect(pool.size()).toBe(0);
  });

  it('[web-api:notice-on-tab-close] the review of whoever let go, marked before a closeAll, does not destroy again or reattach the listener', async () => {
    const { pool, open, transports, unload } = setup();
    const session = pool.acquire('ws:doc-1', open);
    pool.release(session);
    pool.closeAll();
    await settled();

    expect(firstTransport(transports).calls.destroy).toBe(1);
    expect(unload.listeners.size).toBe(0);
  });

  it('[web-api:notice-on-tab-close] outside the browser (no target) a pending edit puts no listener and the session keeps waiting', async () => {
    const pool = createDocSessionPool<DocEditorSession>({ unloadTarget: () => null });
    const transport = fakeTransport();
    const session = pool.acquire('ws:doc-1', () => {
      const created = openDocEditorSession({ doc: new Y.Doc(), connect: transport.connect, onStored: () => undefined });
      opened.push(created);
      return created;
    });

    typeIn(session);
    pool.release(session);
    await settled();

    expect(transport.calls.destroy).toBe(0);
    expect(pool.size()).toBe(1);
  });
});

describe('[web-api:doc-archive-trash-client] the doc archived or sent to the Trash does not hold the tab', () => {
  it('[web-api:doc-archive-trash-client] the server closing the connections with forbidden (archived or in the Trash) destroys the released session with a pending edit and takes off the tab-close warning', async () => {
    const { pool, open, transports, unload } = setup();
    const session = pool.acquire('ws:doc-1', open);
    const transport = firstTransport(transports);
    transport.emit().onStatus('connected');
    transport.emit().onSynced();
    typeIn(session);
    pool.release(session);
    await settled();
    expect(unload.listeners.size).toBe(1);
    expect(transport.calls.destroy).toBe(0);

    transport.emit().onClose({ code: 4400, reason: 'forbidden' });

    expect(transport.calls.destroy).toBe(1);
    expect(pool.size()).toBe(0);
    expect(unload.listeners.size).toBe(0);
  });
});
