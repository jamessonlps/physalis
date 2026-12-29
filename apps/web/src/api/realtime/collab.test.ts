import { readFileSync } from 'node:fs';
import { COLLAB_STORED_TYPE, COLLAB_UNAVAILABLE_REASON, DOC_EDITOR_SCHEMA_VERSION } from '@physalis/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import {
  COLLAB_CLOSE_CODE,
  COLLAB_RETRY_FIRST_MS,
  COLLAB_RETRY_MAX_MS,
  collabRetryDelay,
  collabUrl,
  lockOf,
  openDocSession,
  STORED_INVALIDATION_INTERVAL_MS,
  type CollabTransport,
  type CollabTransportEvents,
  type DocSession,
} from './collab';
import type { PresenceIdentity } from './collab-presence';

function fakeTransport() {
  const calls = { stop: 0, destroy: 0 };
  const published: Array<PresenceIdentity | null> = [];
  let events: CollabTransportEvents | null = null;
  const transport: CollabTransport = {
    origin: Symbol('transport'),
    stop: () => {
      calls.stop += 1;
    },
    publishIdentity: (identity) => {
      published.push(identity);
    },
    destroy: () => {
      calls.destroy += 1;
    },
  };
  return {
    calls,
    published,
    connect: (next: CollabTransportEvents) => {
      events = next;
      return transport;
    },
    emit(): CollabTransportEvents {
      if (events === null) throw new Error('the transport is not open yet');
      return events;
    },
  };
}

function storedFields(doc: Y.Doc, storedAt: string | null = '2026-11-18T14:32:10.000Z') {
  const snapshot = Buffer.from(Y.encodeSnapshot(Y.snapshot(doc))).toString('base64');
  return { type: COLLAB_STORED_TYPE, snapshot, storedAt };
}

function storedPayload(doc: Y.Doc, storedAt: string | null = '2026-11-18T14:32:10.000Z'): string {
  return JSON.stringify(storedFields(doc, storedAt));
}

const microtask = () => Promise.resolve();
const AT = '2026-11-18T14:32:10.000Z';

describe('[web-api:collaboration-address] the address and the lock', () => {
  it('[web-api:collaboration-address] collabUrl uses ws: over http: and wss: over https:, the same host (with port) and the schema in the query', () => {
    expect(collabUrl({ protocol: 'http:', host: 'localhost:5173' })).toBe(`ws://localhost:5173/collab?schema=${String(DOC_EDITOR_SCHEMA_VERSION)}`);
    expect(collabUrl({ protocol: 'https:', host: 'physalis.example.com' })).toBe(`wss://physalis.example.com/collab?schema=${String(DOC_EDITOR_SCHEMA_VERSION)}`);
    expect(collabUrl({ protocol: 'https:', host: 'example.com:8443' })).toBe(`wss://example.com:8443/collab?schema=${String(DOC_EDITOR_SCHEMA_VERSION)}`);
  });

  it('[web-api:collaboration-address] lockOf returns the four reasons and treats an unknown one as forbidden', () => {
    expect(lockOf('forbidden')).toBe('forbidden');
    expect(lockOf('schema_outdated')).toBe('schema_outdated');
    expect(lockOf('schema_unsupported')).toBe('schema_unsupported');
    expect(lockOf('too_big')).toBe('too_big');
    expect(lockOf('new_reason')).toBe('forbidden');
    expect(lockOf('')).toBe('forbidden');
  });

  it('[web-api:collaboration-address] the closing code is the collaboration server’s', () => {
    const server = readFileSync(new URL('../../../../collab/src/server.ts', import.meta.url), 'utf8');
    expect(server).toContain(`COLLAB_CLOSE_CODE = ${String(COLLAB_CLOSE_CODE)}`);
  });
});

describe('[web-api:collaboration-state] the connection and the lock', () => {
  let doc: Y.Doc;
  beforeEach(() => {
    doc = new Y.Doc();
  });
  afterEach(() => {
    doc.destroy();
  });

  function open(transport = fakeTransport()) {
    const session = openDocSession({ doc, connect: transport.connect, onStored: () => undefined });
    return { session, transport };
  }

  it('[web-api:collaboration-state] starts connecting, goes to connected and to the first sync, and notifies the listeners on each change', () => {
    const { session, transport } = open();
    const seen: string[] = [];
    session.subscribe(() => {
      const { connection, synced } = session.snapshot();
      seen.push(`${connection}:${String(synced)}`);
    });
    expect(session.snapshot()).toEqual({ connection: 'connecting', synced: false, saved: false, savedAt: null, lock: null, peers: [] });

    transport.emit().onStatus('connected');
    transport.emit().onSynced();

    expect(session.snapshot()).toMatchObject({ connection: 'connected', synced: true, lock: null });
    expect(seen).toEqual(['connected:false', 'connected:true']);
  });

  it('[web-api:collaboration-state] synced does not go back to false when disconnecting and reconnecting; the provider reconnects on its own (the session does not stop)', () => {
    const { session, transport } = open();
    transport.emit().onStatus('connected');
    transport.emit().onSynced();

    transport.emit().onStatus('disconnected');
    expect(session.snapshot()).toMatchObject({ connection: 'disconnected', synced: true });
    transport.emit().onStatus('connecting');
    transport.emit().onStatus('connected');
    expect(session.snapshot()).toMatchObject({ connection: 'connected', synced: true });
    expect(transport.calls.stop).toBe(0);
  });

  it('[web-api:collaboration-state] a change that changes nothing does not notify the listeners or swap the state object', () => {
    const { session, transport } = open();
    const listener = vi.fn();
    session.subscribe(listener);
    const before = session.snapshot();

    transport.emit().onStatus('connecting');

    expect(listener).not.toHaveBeenCalled();
    expect(session.snapshot()).toBe(before);
  });

  it('[web-api:collaboration-state] a refusal in the authentication sets the lock for the reason and stops reconnecting', () => {
    for (const reason of ['forbidden', 'schema_outdated', 'schema_unsupported', 'too_big'] as const) {
      const { session, transport } = open();
      transport.emit().onAuthenticationFailed(reason);
      expect(session.snapshot().lock).toBe(reason);
      expect(transport.calls.stop).toBe(1);
      session.destroy();
    }
    const { session, transport } = open();
    transport.emit().onAuthenticationFailed('something-new');
    expect(session.snapshot().lock).toBe('forbidden');
    expect(transport.calls.stop).toBe(1);
  });

  it('[web-api:collaboration-state] closing with 4400 sets the lock by the reason; closing the doc with code 1000 and a known reason too; other closings do not', () => {
    const closed4400 = open();
    closed4400.transport.emit().onClose({ code: COLLAB_CLOSE_CODE, reason: 'too_big' });
    expect(closed4400.session.snapshot().lock).toBe('too_big');
    expect(closed4400.transport.calls.stop).toBe(1);

    const unknown4400 = open();
    unknown4400.transport.emit().onClose({ code: COLLAB_CLOSE_CODE, reason: 'another' });
    expect(unknown4400.session.snapshot().lock).toBe('forbidden');

    const message1000 = open();
    message1000.transport.emit().onClose({ code: 1000, reason: 'forbidden' });
    expect(message1000.session.snapshot().lock).toBe('forbidden');

    const normal = open();
    normal.transport.emit().onClose({ code: 1006, reason: '' });
    normal.transport.emit().onClose({ code: 1000, reason: 'Normal Closure' });
    expect(normal.session.snapshot().lock).toBeNull();
    expect(normal.transport.calls.stop).toBe(0);
  });

  it('[web-api:collaboration-state] a refusal counted still inside connect, for the transport right after it opens', () => {
    const calls = { stop: 0, destroy: 0 };
    const session = openDocSession({
      doc,
      onStored: () => undefined,
      connect: (events) => {
        events.onAuthenticationFailed('schema_outdated');
        return {
          origin: null,
          stop: () => {
            calls.stop += 1;
          },
          publishIdentity: () => undefined,
          destroy: () => {
            calls.destroy += 1;
          },
        };
      },
    });
    expect(session.snapshot().lock).toBe('schema_outdated');
    expect(calls.stop).toBe(1);
  });

  it('[web-api:collaboration-state] destroy is idempotent, releases the listeners and the document’s listener', async () => {
    const { session, transport } = open();
    const listener = vi.fn();
    session.subscribe(listener);
    transport.emit().onStatus('connected');
    expect(listener).toHaveBeenCalledTimes(1);

    session.destroy();
    session.destroy();

    expect(transport.calls.destroy).toBe(1);
    doc.getText('t').insert(0, 'x');
    await microtask();
    transport.emit().onStatus('disconnected');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('[web-api:collaboration-state] subscribe returns the function that releases only that listener', () => {
    const { session, transport } = open();
    const kept = vi.fn();
    const dropped = vi.fn();
    session.subscribe(kept);
    session.subscribe(dropped)();

    transport.emit().onStatus('connected');

    expect(kept).toHaveBeenCalledTimes(1);
    expect(dropped).not.toHaveBeenCalled();
  });
});

describe('[web-api:collaboration-saved] "Saved" only comes from the server', () => {
  let doc: Y.Doc;
  let remote: Y.Doc;
  beforeEach(() => {
    doc = new Y.Doc();
    remote = new Y.Doc();
  });
  afterEach(() => {
    doc.destroy();
    remote.destroy();
  });

  function open(covers?: (stored: Y.Snapshot, doc: Y.Doc) => boolean) {
    const transport = fakeTransport();
    const session: DocSession = openDocSession({ doc, connect: transport.connect, onStored: () => undefined, ...(covers ? { covers } : {}) });
    return { session, transport };
  }

  it('[web-api:collaboration-saved] with no message it is never saved, not even with the document synced', async () => {
    const { session, transport } = open();
    transport.emit().onStatus('connected');
    transport.emit().onSynced();
    doc.getText('t').insert(0, 'text');
    await microtask();
    expect(session.snapshot()).toMatchObject({ synced: true, saved: false, savedAt: null });
  });

  it('[web-api:collaboration-saved] the message that covers the current state turns "Saved" on, with its savedAt; with no date it means "Saved" with no time', async () => {
    const { session, transport } = open();
    doc.getText('t').insert(0, 'text');

    transport.emit().onStateless(storedPayload(doc));
    await microtask();
    expect(session.snapshot()).toMatchObject({ saved: true, savedAt: AT });

    transport.emit().onStateless(storedPayload(doc, null));
    await microtask();
    expect(session.snapshot()).toMatchObject({ saved: true, savedAt: null });
  });

  it('[web-api:collaboration-saved] typing drops "Saved" at once; the next write turns it back on', async () => {
    const { session, transport } = open();
    doc.getText('t').insert(0, 'a');
    transport.emit().onStateless(storedPayload(doc));
    await microtask();
    expect(session.snapshot().saved).toBe(true);

    doc.getText('t').insert(1, 'b');
    expect(session.snapshot().saved).toBe(false);
    await microtask();
    expect(session.snapshot().saved).toBe(false);

    transport.emit().onStateless(storedPayload(doc, '2026-11-18T14:40:00.000Z'));
    await microtask();
    expect(session.snapshot()).toMatchObject({ saved: true, savedAt: '2026-11-18T14:40:00.000Z' });
  });

  it('[web-api:collaboration-saved] deleting text with no insert also drops "Saved" (the state vector does not change)', async () => {
    const { session, transport } = open();
    const text = doc.getText('t');
    text.insert(0, 'abcdef');
    transport.emit().onStateless(storedPayload(doc));
    await microtask();
    expect(session.snapshot().saved).toBe(true);
    const vectorBefore = Y.encodeStateVector(doc);

    text.delete(1, 3);

    expect(Y.encodeStateVector(doc)).toEqual(vectorBefore);
    expect(session.snapshot().saved).toBe(false);
    await microtask();
    expect(session.snapshot().saved).toBe(false);
  });

  it('[web-api:collaboration-saved] a remote update drops "Saved" at once', async () => {
    const { session, transport } = open();
    doc.getText('t').insert(0, 'a');
    transport.emit().onStateless(storedPayload(doc));
    await microtask();
    expect(session.snapshot().saved).toBe(true);

    remote.getText('other').insert(0, 'from another tab');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote));

    expect(session.snapshot().saved).toBe(false);
    await microtask();
    expect(session.snapshot().saved).toBe(false);
  });

  it('[web-api:collaboration-saved] the message of an older snapshot keeps "Saved" at false', async () => {
    const { session, transport } = open();
    doc.getText('t').insert(0, 'a');
    const older = storedPayload(doc, '2026-11-18T14:00:00.000Z');
    doc.getText('t').insert(1, 'b');

    transport.emit().onStateless(older);
    await microtask();

    expect(session.snapshot().saved).toBe(false);
  });

  it('[web-api:collaboration-saved] the update that makes the document reach the confirmed snapshot turns "Saved" on (the confirmation arrived before the sync)', async () => {
    const { session, transport } = open();
    remote.getText('t').insert(0, 'from the server');
    transport.emit().onStateless(storedPayload(remote));
    await microtask();
    expect(session.snapshot().saved).toBe(false);

    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote));
    await microtask();

    expect(session.snapshot().saved).toBe(true);
  });

  it('[web-api:collaboration-saved] invalid messages and those of another type are ignored', async () => {
    const { session, transport } = open();
    doc.getText('t').insert(0, 'a');
    const listener = vi.fn();
    session.subscribe(listener);
    const good = storedFields(doc);
    const payloads = [
      'is not json',
      '{"type":"stored"',
      JSON.stringify({ ...good, type: 'saved' }),
      JSON.stringify({ ...good, snapshot: 'this is not base64!' }),
      JSON.stringify({ ...good, storedAt: 'yesterday' }),
      JSON.stringify({ type: 'cursor', x: 1 }),
      JSON.stringify({ ...good, snapshot: Buffer.from([255, 255, 255, 255, 255, 255]).toString('base64') }),
    ];

    for (const payload of payloads) transport.emit().onStateless(payload);
    await microtask();

    expect(listener).not.toHaveBeenCalled();
    expect(session.snapshot()).toMatchObject({ saved: false, savedAt: null });
  });

  it('[web-api:collaboration-saved] at most one comparison per microtask, however many messages and updates arrive', async () => {
    const covers = vi.fn(() => true);
    const { transport } = open(covers);
    doc.getText('t').insert(0, 'a');
    await microtask();
    covers.mockClear();
    const payload = storedPayload(doc);

    transport.emit().onStateless(payload);
    transport.emit().onStateless(payload);
    doc.getText('t').insert(1, 'b');
    doc.getText('t').insert(2, 'c');
    expect(covers).not.toHaveBeenCalled();
    await microtask();
    expect(covers).toHaveBeenCalledTimes(1);

    doc.getText('t').insert(3, 'd');
    await microtask();
    expect(covers).toHaveBeenCalledTimes(2);
  });

  it('[web-api:collaboration-saved] the comparison marked before the destroy does not run after it', async () => {
    const covers = vi.fn(() => true);
    const { session } = open(covers);
    doc.getText('t').insert(0, 'a');
    session.destroy();
    await microtask();
    expect(covers).not.toHaveBeenCalled();
  });
});

describe('[web-api:collaboration-session] the doc’s query invalidation and the stability of the state', () => {
  let doc: Y.Doc;
  let clock: number;
  beforeEach(() => {
    vi.useFakeTimers();
    doc = new Y.Doc();
    clock = 1_000_000;
  });
  afterEach(() => {
    vi.useRealTimers();
    doc.destroy();
  });

  function open() {
    const transport = fakeTransport();
    const onStored = vi.fn();
    const session = openDocSession({ doc, connect: transport.connect, onStored, now: () => clock });
    const advance = (ms: number) => {
      clock += ms;
      vi.advanceTimersByTime(ms);
    };
    return { session, transport, onStored, advance };
  }

  it('[web-api:collaboration-session] the first confirmation invalidates at once, and the following ones within 5 s become one, at the end of the window', () => {
    const { transport, onStored, advance } = open();
    doc.getText('t').insert(0, 'a');
    const payload = storedPayload(doc);

    transport.emit().onStateless(payload);
    expect(onStored).toHaveBeenCalledTimes(1);

    advance(1000);
    transport.emit().onStateless(payload);
    advance(1000);
    transport.emit().onStateless(payload);
    expect(onStored).toHaveBeenCalledTimes(1);

    advance(STORED_INVALIDATION_INTERVAL_MS - 2000 - 1);
    expect(onStored).toHaveBeenCalledTimes(1);
    advance(1);
    expect(onStored).toHaveBeenCalledTimes(2);

    advance(STORED_INVALIDATION_INTERVAL_MS * 3);
    expect(onStored).toHaveBeenCalledTimes(2);
  });

  it('[web-api:collaboration-session] after the window, the next confirmation invalidates at once again', () => {
    const { transport, onStored, advance } = open();
    doc.getText('t').insert(0, 'a');
    const payload = storedPayload(doc);

    transport.emit().onStateless(payload);
    advance(STORED_INVALIDATION_INTERVAL_MS);
    transport.emit().onStateless(payload);

    expect(onStored).toHaveBeenCalledTimes(2);
  });

  it('[web-api:collaboration-session] the invalid message and the load-state one (with no date) do not invalidate', () => {
    const { transport, onStored } = open();
    transport.emit().onStateless('garbage');
    transport.emit().onStateless(storedPayload(doc, null));
    expect(onStored).not.toHaveBeenCalled();
  });

  it('[web-api:collaboration-session] destroy cancels the invalidation that was scheduled', () => {
    const { session, transport, onStored, advance } = open();
    doc.getText('t').insert(0, 'a');
    const payload = storedPayload(doc);
    transport.emit().onStateless(payload);
    advance(10);
    transport.emit().onStateless(payload);

    session.destroy();
    advance(STORED_INVALIDATION_INTERVAL_MS * 2);

    expect(onStored).toHaveBeenCalledTimes(1);
  });

  it('[web-api:collaboration-session] snapshot and subscribe are stable between reads (useSyncExternalStore), and the snapshot changes only when something changes', () => {
    const { session, transport } = open();
    const first = session.snapshot();
    expect(session.snapshot()).toBe(first);
    expect(session.subscribe).toBe(session.subscribe);

    transport.emit().onStatus('connected');
    const second = session.snapshot();
    expect(second).not.toBe(first);
    expect(session.snapshot()).toBe(second);
  });
});

describe('[web-api:session-with-presence] the other tabs in the session', () => {
  const ME: PresenceIdentity = { id: 'u-eu', name: 'John' };
  let doc: Y.Doc;
  let session: DocSession | null = null;

  beforeEach(() => {
    doc = new Y.Doc();
  });

  afterEach(() => {
    session?.destroy();
    session = null;
    doc.destroy();
  });

  function open(transport = fakeTransport(), identity: PresenceIdentity | null = ME) {
    session = openDocSession({ doc, connect: transport.connect, onStored: () => undefined, identity });
    return { session, transport };
  }

  function states(...others: Array<{ clientId: number; [field: string]: unknown }>) {
    return [{ clientId: doc.clientID, user: ME }, ...others];
  }

  it('[web-api:session-with-presence] publishes the identity once on opening; with none, or with the doc refused on opening, nothing is published', () => {
    const { transport } = open();
    expect(transport.published).toEqual([ME]);

    const anonymous = fakeTransport();
    openDocSession({ doc, connect: anonymous.connect, onStored: () => undefined }).destroy();
    expect(anonymous.published).toEqual([]);

    const refused = fakeTransport();
    const early = openDocSession({
      doc,
      connect: (events) => {
        const opened = refused.connect(events);
        events.onAuthenticationFailed('forbidden');
        return opened;
      },
      onStored: () => undefined,
      identity: ME,
    });
    expect(refused.published).toEqual([]);
    expect(refused.calls.stop).toBe(1);
    early.destroy();
  });

  it('[web-api:session-with-presence] the tabs enter the state and notify the listeners; this tab stays out, and its other tabs become "self"', () => {
    const { session: opened, transport } = open();
    const listener = vi.fn();
    opened.subscribe(listener);
    transport.emit().onStatus('connected');
    listener.mockClear();

    transport.emit().onPeers(states({ clientId: 2, user: { id: 'u-ana', name: 'Ana' } }, { clientId: 3, user: ME }, { clientId: 4, user: ME }));

    expect(listener).toHaveBeenCalledTimes(1);
    expect(opened.snapshot().peers).toEqual([
      { id: 'u-ana', name: 'Ana', self: false },
      { id: 'u-eu', name: 'John', self: true },
    ]);
  });

  it('[web-api:session-with-presence] with no change in the tabs there is no notice and the same state object; the other tab that leaves leaves the state', () => {
    const { session: opened, transport } = open();
    transport.emit().onStatus('connected');
    transport.emit().onPeers(states({ clientId: 2, user: { id: 'u-ana', name: 'Ana' } }));
    const before = opened.snapshot();
    const listener = vi.fn();
    opened.subscribe(listener);

    transport.emit().onPeers(states({ clientId: 2, user: { id: 'u-ana', name: 'Ana' }, cursor: null }));
    expect(listener).not.toHaveBeenCalled();
    expect(opened.snapshot()).toBe(before);

    transport.emit().onPeers(states());
    expect(listener).toHaveBeenCalledTimes(1);
    expect(opened.snapshot().peers).toEqual([]);
  });

  it('[web-api:session-with-presence] the tabs vanish when the connection drops and when the session is destroyed; nothing enters after destroying', () => {
    const { session: opened, transport } = open();
    transport.emit().onStatus('connected');
    transport.emit().onPeers(states({ clientId: 2, user: { id: 'u-ana', name: 'Ana' } }));
    expect(opened.snapshot().peers).toHaveLength(1);

    transport.emit().onStatus('disconnected');
    expect(opened.snapshot()).toMatchObject({ connection: 'disconnected', peers: [] });

    transport.emit().onStatus('connected');
    transport.emit().onPeers(states({ clientId: 2, user: { id: 'u-ana', name: 'Ana' } }));
    expect(opened.snapshot().peers).toHaveLength(1);

    opened.destroy();
    expect(opened.snapshot().peers).toEqual([]);
    transport.emit().onPeers(states({ clientId: 5, user: { id: 'u-bia', name: 'Bia' } }));
    expect(opened.snapshot().peers).toEqual([]);
  });

  it('[web-api:session-with-presence] the new identity is published in the same session, without reopening the transport or swapping the document; the same one does not publish again', () => {
    const transport = fakeTransport();
    let connects = 0;
    session = openDocSession({
      doc,
      connect: (events) => {
        connects += 1;
        return transport.connect(events);
      },
      onStored: () => undefined,
      identity: ME,
    });
    transport.emit().onStatus('connected');
    transport.emit().onSynced();
    doc.getText('t').insert(0, 'local edit');
    transport.emit().onPeers(states({ clientId: 3, user: { id: 'u-eu', name: 'John' } }));
    const listener = vi.fn();
    session.subscribe(listener);

    session.publishIdentity({ id: 'u-eu', name: 'John' });
    expect(transport.published).toEqual([ME]);
    expect(listener).not.toHaveBeenCalled();

    const renamed: PresenceIdentity = { id: 'u-eu', name: 'John Doe' };
    session.publishIdentity(renamed);
    expect(transport.published).toEqual([ME, renamed]);
    expect(connects).toBe(1);
    expect(transport.calls).toEqual({ stop: 0, destroy: 0 });
    expect(doc.getText('t').toJSON()).toBe('local edit');
    expect(session.snapshot()).toMatchObject({ connection: 'connected', synced: true });

    session.publishIdentity({ id: 'u-another', name: 'Other' });
    expect(session.snapshot().peers).toEqual([{ id: 'u-eu', name: 'John', self: false }]);

    session.publishIdentity(null);
    expect(transport.published.at(-1)).toBeNull();
  });

  it('[web-api:session-with-presence] with the doc refused, after the connection drops or after destroying, the new identity goes nowhere', () => {
    const refused = fakeTransport();
    const locked = openDocSession({ doc, connect: refused.connect, onStored: () => undefined, identity: ME });
    refused.emit().onAuthenticationFailed('forbidden');
    locked.publishIdentity({ id: 'u-eu', name: 'Another name' });
    expect(refused.published).toEqual([ME]);
    locked.destroy();

    const { session: opened, transport } = open();
    transport.emit().onStatus('connected');
    transport.emit().onPeers(states({ clientId: 3, user: ME }));
    transport.emit().onStatus('disconnected');
    opened.publishIdentity({ id: 'u-another', name: 'Other' });
    expect(opened.snapshot().peers).toEqual([]);

    opened.destroy();
    opened.publishIdentity({ id: 'u-eu', name: 'After' });
    expect(transport.published.map((identity) => identity?.name)).toEqual(['John', 'Other']);
  });

  it('[web-api:session-with-presence] with no identity, nobody is marked as you', () => {
    const { session: opened, transport } = open(fakeTransport(), null);
    transport.emit().onPeers(states({ clientId: 3, user: ME }));
    expect(opened.snapshot().peers).toEqual([{ id: 'u-eu', name: 'John', self: false }]);
  });
});

function fakeTransports() {
  const opened: Array<{ events: CollabTransportEvents; origin: symbol; calls: { stop: number; destroy: number }; published: Array<PresenceIdentity | null> }> = [];
  return {
    opened,
    connect: (events: CollabTransportEvents): CollabTransport => {
      const published: Array<PresenceIdentity | null> = [];
      const entry = { events, origin: Symbol(`transport ${String(opened.length)}`), calls: { stop: 0, destroy: 0 }, published };
      opened.push(entry);
      return {
        origin: entry.origin,
        stop: () => {
          entry.calls.stop += 1;
        },
        publishIdentity: (identity) => {
          entry.published.push(identity);
        },
        destroy: () => {
          entry.calls.destroy += 1;
        },
      };
    },
    last() {
      const entry = opened.at(-1);
      if (entry === undefined) throw new Error('no open transport');
      return entry;
    },
  };
}

describe('[web-api:collaboration-retry] the transient load failure retries without locking', () => {
  let doc: Y.Doc;

  beforeEach(() => {
    vi.useFakeTimers();
    doc = new Y.Doc();
  });

  afterEach(() => {
    vi.useRealTimers();
    doc.destroy();
  });

  it('[web-api:collaboration-retry] the wait doubles with each attempt, up to the 30 s ceiling', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 10].map(collabRetryDelay)).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000]);
    expect(COLLAB_RETRY_FIRST_MS).toBe(1000);
    expect(COLLAB_RETRY_MAX_MS).toBe(30_000);
  });

  it('[web-api:collaboration-retry] "unavailable" leaves the tab connecting, with no lock; after the wait, another transport opens over the same document and the sync returns to normal', () => {
    const transports = fakeTransports();
    const session = openDocSession({ doc, onStored: () => undefined, connect: transports.connect, identity: { id: 'me', name: 'Eu' } });
    const first = transports.last();
    first.events.onStatus('connected');
    first.events.onAuthenticationFailed(COLLAB_UNAVAILABLE_REASON);

    expect(session.snapshot()).toMatchObject({ connection: 'connecting', lock: null, synced: false });
    expect(first.calls.stop).toBe(0);
    vi.advanceTimersByTime(COLLAB_RETRY_FIRST_MS - 1);
    expect(transports.opened).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(transports.opened).toHaveLength(2);
    expect(first.calls.destroy).toBe(1);

    const second = transports.last();
    expect(second.published).toEqual([{ id: 'me', name: 'Eu' }]);
    second.events.onStatus('connected');
    expect(session.snapshot().connection).toBe('connecting');
    second.events.onStatus('disconnected');
    expect(session.snapshot()).toMatchObject({ connection: 'connecting', peers: [] });
    second.events.onSynced();
    expect(session.snapshot()).toMatchObject({ connection: 'connected', synced: true, lock: null });
    second.events.onStatus('disconnected');
    expect(session.snapshot().connection).toBe('disconnected');
    session.destroy();
    expect(second.calls.destroy).toBe(1);
  });

  it('[web-api:collaboration-retry] the wait grows with each consecutive failure and goes back to the first one after a sync', () => {
    const transports = fakeTransports();
    const delays: number[] = [];
    openDocSession({
      doc,
      onStored: () => undefined,
      connect: transports.connect,
      retryDelay: (attempt) => {
        delays.push(attempt);
        return 10;
      },
    });
    for (let index = 0; index < 3; index += 1) {
      transports.last().events.onAuthenticationFailed(COLLAB_UNAVAILABLE_REASON);
      transports.last().events.onAuthenticationFailed(COLLAB_UNAVAILABLE_REASON);
      vi.advanceTimersByTime(10);
    }
    expect(delays).toEqual([0, 1, 2]);
    transports.last().events.onSynced();
    transports.last().events.onAuthenticationFailed(COLLAB_UNAVAILABLE_REASON);
    expect(delays).toEqual([0, 1, 2, 0]);
    expect(transports.opened).toHaveLength(4);
  });

  it('[web-api:collaboration-retry] the events of the swapped transport no longer count, and the edit only sees the current transport’s origin', async () => {
    const transports = fakeTransports();
    const session = openDocSession({ doc, onStored: () => undefined, connect: transports.connect });
    const first = transports.last();
    first.events.onAuthenticationFailed(COLLAB_UNAVAILABLE_REASON);
    vi.advanceTimersByTime(COLLAB_RETRY_FIRST_MS);
    const second = transports.last();
    second.events.onSynced();
    const before = session.snapshot();

    first.events.onStatus('disconnected');
    first.events.onSynced();
    first.events.onAuthenticationFailed('forbidden');
    first.events.onClose({ code: COLLAB_CLOSE_CODE, reason: 'too_big' });
    first.events.onStateless(storedPayload(doc));
    first.events.onPeers([{ clientId: 99, presence: { id: 'another', name: 'Other' } }]);
    first.events.onAuthenticationFailed(COLLAB_UNAVAILABLE_REASON);
    expect(session.snapshot()).toBe(before);
    expect(transports.opened).toHaveLength(2);

    doc.transact(() => {
      doc.getText('t').insert(0, 'from the server');
    }, second.origin);
    await microtask();
    expect(session.hasLocalChanges()).toBe(false);
    doc.transact(() => {
      doc.getText('t').insert(0, 'x');
    }, first.origin);
    expect(session.hasLocalChanges()).toBe(true);
  });

  it('[web-api:collaboration-retry] a real refusal locks as before and does not retry; destroying during the wait cancels the attempt', () => {
    const transports = fakeTransports();
    const locked = openDocSession({ doc, onStored: () => undefined, connect: transports.connect });
    transports.last().events.onAuthenticationFailed('forbidden');
    transports.last().events.onAuthenticationFailed(COLLAB_UNAVAILABLE_REASON);
    vi.advanceTimersByTime(COLLAB_RETRY_MAX_MS);
    expect(locked.snapshot().lock).toBe('forbidden');
    expect(transports.opened).toHaveLength(1);

    const other = fakeTransports();
    const waiting = openDocSession({ doc, onStored: () => undefined, connect: other.connect });
    other.last().events.onAuthenticationFailed(COLLAB_UNAVAILABLE_REASON);
    waiting.destroy();
    vi.advanceTimersByTime(COLLAB_RETRY_MAX_MS);
    expect(other.opened).toHaveLength(1);
    expect(other.last().calls.destroy).toBe(1);
  });
});
