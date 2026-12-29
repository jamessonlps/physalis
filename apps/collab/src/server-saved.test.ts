import { COLLAB_STORED_TYPE, collabDocumentName, parseCollabStoredMessage, type CollabStoredMessage } from '@physalis/contracts';
import type { CollabDocKey } from '@physalis/core';
import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { FakeCollabStore } from '../test-kit/fake-store.ts';
import { harness } from '../test-kit/harness.ts';
import { openTab, until, type Tab } from '../test-kit/tabs.ts';
import { appendValue } from './projections.ts';

const servers = harness();
const tabs: Tab[] = [];

function tab(options: Parameters<typeof openTab>[0]): Tab {
  const opened = openTab(options);
  tabs.push(opened);
  return opened;
}

afterEach(async () => {
  for (const opened of tabs.splice(0)) opened.destroy();
  await servers.stopAll();
});

const paragraph = (text: string) => [{ type: 'p', children: [{ text }] }];
const CLOCK = Date.parse('2026-11-18T14:32:10.000Z');
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

function confirmations(opened: Tab): CollabStoredMessage[] {
  return opened.stateless.map((payload) => {
    const message = parseCollabStoredMessage(payload);
    if (message === null) throw new Error('invalid stateless message');
    return message;
  });
}

function snapshotCovers(message: CollabStoredMessage, binary: Uint8Array | null): boolean {
  if (binary === null) return false;
  const stored = new Y.Doc();
  try {
    Y.applyUpdate(stored, binary);
    return Y.equalSnapshots(Y.decodeSnapshot(Buffer.from(message.snapshot, 'base64')), Y.snapshot(stored));
  } finally {
    stored.destroy();
  }
}

function lastStored(store: FakeCollabStore, doc: CollabDocKey): Uint8Array | null {
  return store.doc(doc).state;
}

describe('[collab:saved-confirmed] the collab confirms each write to the tabs of the doc', () => {
  it('[collab:saved-confirmed] a write sends the message to the tabs of the doc and to none of another doc, with the snapshot of the stored binary', async () => {
    const { port, store } = await servers.start({ now: () => CLOCK });
    const doc = store.addDoc({ projectionMd: 'Plan' });
    const elsewhere = store.addDoc({ projectionMd: 'Another' });
    const a = tab({ port, doc, token: store.addSession() });
    const b = tab({ port, doc, token: store.addSession() });
    const c = tab({ port, doc: elsewhere, token: store.addSession() });
    await Promise.all([a.synced, b.synced, c.synced]);
    await until(() => a.stateless.length === 1 && b.stateless.length === 1 && c.stateless.length === 1, 'the arrival confirmation of the three tabs');
    const cBefore = c.stateless.length;

    appendValue(a.document, paragraph('From tab A'));

    await until(() => a.stateless.length === 2 && b.stateless.length === 2, 'the save confirmation reaches both tabs of the doc');
    for (const opened of [a, b]) {
      const message = confirmations(opened)[1];
      expect(message).toMatchObject({ type: COLLAB_STORED_TYPE, storedAt: '2026-11-18T14:32:10.000Z' });
      expect(message !== undefined && snapshotCovers(message, lastStored(store, doc))).toBe(true);
    }
    expect(store.doc(doc).revision).toBe(2);
    await settle();
    expect(c.stateless.length).toBe(cBefore);
  });

  it('[collab:saved-confirmed] a tab that arrives later gets the last confirmation; a doc not yet written sends the load state, without a date', async () => {
    const { port, store } = await servers.start({ now: () => CLOCK });
    const doc = store.addDoc({ projectionMd: 'Plan' });
    const a = tab({ port, doc, token: store.addSession() });
    await a.synced;
    await until(() => a.stateless.length === 1, 'the arrival confirmation');
    const [loaded] = confirmations(a);
    expect(loaded).toMatchObject({ type: 'stored', storedAt: null });
    expect(loaded !== undefined && snapshotCovers(loaded, lastStored(store, doc))).toBe(true);

    appendValue(a.document, paragraph('Saved'));
    await until(() => a.stateless.length === 2, 'the save to be confirmed');
    const late = tab({ port, doc, token: store.addSession() });
    await late.synced;
    await until(() => late.stateless.length === 1, 'the late tab receives the last confirmation');

    const [message] = confirmations(late);
    expect(message).toEqual(confirmations(a)[1]);
    expect(message?.storedAt).toBe('2026-11-18T14:32:10.000Z');
    expect(message !== undefined && snapshotCovers(message, lastStored(store, doc))).toBe(true);
  });

  it('[collab:saved-confirmed] a doc with no change sends nothing beyond the arrival confirmation', async () => {
    const { port, store } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Plan' });
    const a = tab({ port, doc, token: store.addSession() });
    await a.synced;
    await until(() => a.stateless.length === 1, 'the arrival confirmation');

    await settle();

    expect(store.count('store')).toBe(0);
    expect(a.stateless.length).toBe(1);
  });

  it('[collab:saved-confirmed] a write that fails sends nothing; the next one that succeeds sends', async () => {
    const { port, store, log } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Plan' });
    const a = tab({ port, doc, token: store.addSession() });
    await a.synced;
    await until(() => a.stateless.length === 1, 'the arrival confirmation');

    store.failNext('store');
    appendValue(a.document, paragraph('First'));
    await until(() => store.count('store') === 1, 'the save with a failure');
    await settle();
    expect(a.stateless.length).toBe(1);

    appendValue(a.document, paragraph('Second'));
    await until(() => a.stateless.length === 2, 'the next save is confirmed');
    const message = confirmations(a)[1];
    expect(message !== undefined && snapshotCovers(message, lastStored(store, doc))).toBe(true);
    expect(JSON.stringify(log.lines)).not.toContain(message?.snapshot ?? 'no-snapshot');
    expect(JSON.stringify(log.lines)).not.toContain('First');
  });

  it('[collab:saved-confirmed] a doc refused for size sends no confirmation, nor to whoever arrives later', async () => {
    const { port, store, server } = await servers.start();
    store.projectionLimit = 100;
    const doc = store.addDoc({ projectionMd: 'Short' });
    const a = tab({ port, doc, token: store.addSession() });
    await a.synced;
    await until(() => a.stateless.length === 1, 'the arrival confirmation');
    const holder = await server.hocuspocus.openDirectConnection(collabDocumentName(doc.workspaceId, doc.docItemId), doc);

    appendValue(a.document, paragraph('z'.repeat(150)));

    expect(await a.closed).toBe('too_big');
    await settle();
    expect(a.stateless.length).toBe(1);
    const late = tab({ port, doc, token: store.addSession() });
    expect(await late.denied).toBe('too_big');
    expect(late.stateless).toEqual([]);
    await holder.disconnect();
  });

  it('[collab:saved-confirmed] an edit during the write in progress: the confirmation covers the stored binary, not the state the tab already has', async () => {
    const { port, store } = await servers.start({ now: () => CLOCK });
    const doc = store.addDoc({ projectionMd: 'Plan' });
    const original = store.store.bind(store);
    const inputs: Uint8Array[] = [];
    let entered: () => void = () => undefined;
    const recordingStarted = new Promise<void>((resolve) => (entered = resolve));
    let release: () => void = () => undefined;
    const barrier = new Promise<void>((resolve) => (release = resolve));
    store.store = async (input) => {
      inputs.push(input.state);
      entered();
      await barrier;
      return original(input);
    };
    const a = tab({ port, doc, token: store.addSession() });
    const b = tab({ port, doc, token: store.addSession() });
    await Promise.all([a.synced, b.synced]);
    await until(() => a.stateless.length === 1 && b.stateless.length === 1, 'the arrival confirmation of both tabs');

    appendValue(a.document, paragraph('First'));
    await recordingStarted;
    appendValue(a.document, paragraph('Second, during the save'));
    await until(() => Y.equalSnapshots(Y.snapshot(a.document), Y.snapshot(b.document)), 'the second edit reaches another tab, via the server');
    release();

    await until(() => a.stateless.length === 3, 'both saves are confirmed');
    const [, first, second] = confirmations(a);
    const [firstBinary, secondBinary] = inputs;
    expect(first !== undefined && firstBinary !== undefined && snapshotCovers(first, firstBinary)).toBe(true);
    expect(first !== undefined && Y.equalSnapshots(Y.decodeSnapshot(Buffer.from(first.snapshot, 'base64')), Y.snapshot(a.document))).toBe(false);
    expect(second !== undefined && secondBinary !== undefined && snapshotCovers(second, secondBinary)).toBe(true);
    expect(second !== undefined && Y.equalSnapshots(Y.decodeSnapshot(Buffer.from(second.snapshot, 'base64')), Y.snapshot(a.document))).toBe(true);
  });

  it('[collab:saved-confirmed] the agent operation (applyOperation) also confirms the write, with its text in the snapshot', async () => {
    const { port, store, server } = await servers.start({ now: () => CLOCK });
    const doc = store.addDoc({ projectionMd: 'Plan' });
    const a = tab({ port, doc, token: store.addSession() });
    await a.synced;
    await until(() => a.stateless.length === 1, 'the arrival confirmation');

    expect(await server.applyOperation(doc, store.addOperation(doc, 'From the **agent**.'))).toEqual({ kind: 'applied' });

    await until(() => a.stateless.length === 2, 'the save of the operation is confirmed');
    const message = confirmations(a)[1];
    expect(message?.storedAt).toBe('2026-11-18T14:32:10.000Z');
    expect(message !== undefined && snapshotCovers(message, lastStored(store, doc))).toBe(true);
    await until(() => {
      const mine = Y.snapshot(a.document);
      return message !== undefined && Y.equalSnapshots(Y.decodeSnapshot(Buffer.from(message.snapshot, 'base64')), mine);
    }, 'the tab state matches the confirmed snapshot');
  });
});
