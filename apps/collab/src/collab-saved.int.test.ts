import { randomUUID } from 'node:crypto';
import { COLLAB_STORED_TYPE, WorkspaceId, parseCollabStoredMessage, type CollabStoredMessage } from '@physalis/contracts';
import { openCore, openCollabStore, type CollabDocKey, type OpenedCore } from '@physalis/core';
import { createCoreFixture, openPersonSession, openTestDb, waitFor, type CoreFixture, type TestDb } from '@physalis/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { z } from 'zod';
import { memoryLog } from '../test-kit/harness.ts';
import { ORIGIN, openTab, type Tab } from '../test-kit/tabs.ts';
import { appendValue } from './projections.ts';
import { createCollabServer } from './server.ts';

let testDb: TestDb;
let opened: OpenedCore;
let fx: CoreFixture;
const cleanups: (() => Promise<void> | void)[] = [];

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  opened = openCore(testDb.connectionString, { max: 10 });
});

afterAll(async () => {
  await opened.close();
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the save confirmation');
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function newDoc(contentMd: string): Promise<CollabDocKey> {
  const { response } = await opened.core.createDoc(fx.ctx, { title: 'Doc', location: { kind: 'space', id: fx.spaceId }, contentMd }, `doc-${randomUUID()}`);
  return { workspaceId: WorkspaceId.parse(fx.workspaceId), docItemId: response.id };
}

const StateRow = z.object({ state: z.instanceof(Buffer).nullable() });

async function storedBinary(doc: CollabDocKey): Promise<Uint8Array | null> {
  const result = await testDb.pool.query('select d.ydoc as "state" from docs d where d.workspace_id = $1 and d.item_id = $2', [doc.workspaceId, doc.docItemId]);
  return StateRow.parse(result.rows[0]).state;
}

function covers(message: CollabStoredMessage, binary: Uint8Array | null): boolean {
  if (binary === null) return false;
  const stored = new Y.Doc();
  try {
    Y.applyUpdate(stored, binary);
    return Y.equalSnapshots(Y.decodeSnapshot(Buffer.from(message.snapshot, 'base64')), Y.snapshot(stored));
  } finally {
    stored.destroy();
  }
}

function messages(tab: Tab): CollabStoredMessage[] {
  return tab.stateless.map((payload) => {
    const message = parseCollabStoredMessage(payload);
    if (message === null) throw new Error('invalid stateless message');
    return message;
  });
}

async function startCollab(): Promise<{ port: number }> {
  const store = openCollabStore(testDb.connectionString);
  const server = createCollabServer({ store, allowedOrigins: [ORIGIN], debounceMs: 50, idleUnloadMs: 600_000, health: () => Promise.resolve(true), log: memoryLog() });
  const port = await server.listen(0, '127.0.0.1');
  cleanups.push(async () => {
    await server.close(2000);
    await store.close();
  });
  return { port };
}

async function openAs(port: number, doc: CollabDocKey): Promise<Tab> {
  const { token } = await openPersonSession(testDb.db, fx.ctx);
  const tab = openTab({ port, doc, token });
  cleanups.push(() => {
    tab.destroy();
  });
  await tab.synced;
  return tab;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

describe('[collab:saved-confirmed-live] the write confirmation against the real Postgres', () => {
  it('[collab:saved-confirmed-live] the tab writes, the collab writes and the tab receives the snapshot equal to the binary in the database; the second tab receives the same one on connecting', async () => {
    const doc = await newDoc('Start of the doc.');
    const { port } = await startCollab();
    const a = await openAs(port, doc);
    await waitFor(() => a.stateless.length === 1, { timeoutMs: 10_000, description: 'the arrival confirmation' });
    const [loaded] = messages(a);
    expect(loaded).toMatchObject({ type: COLLAB_STORED_TYPE, storedAt: null });
    expect(loaded !== undefined && covers(loaded, await storedBinary(doc))).toBe(true);

    appendValue(a.document, [{ type: 'p', children: [{ text: 'Written in tab A.' }] }]);

    await waitFor(() => a.stateless.length === 2, { timeoutMs: 10_000, description: 'the save to be confirmed' });
    const stored = messages(a)[1];
    expect(Number.isNaN(Date.parse(stored?.storedAt ?? ''))).toBe(false);
    expect(stored !== undefined && covers(stored, await storedBinary(doc))).toBe(true);
    expect(stored !== undefined && Y.equalSnapshots(Y.decodeSnapshot(Buffer.from(stored.snapshot, 'base64')), Y.snapshot(a.document))).toBe(true);

    const b = await openAs(port, doc);
    await waitFor(() => b.stateless.length === 1, { timeoutMs: 10_000, description: 'tab B to receive the last confirmation' });
    expect(messages(b)[0]).toEqual(stored);
  }, 60_000);

  it('[collab:saved-confirmed-live] after the doc is refused (deleted with the tab open), no new message goes out', async () => {
    const doc = await newDoc('Doc that will disappear.');
    const { port } = await startCollab();
    const a = await openAs(port, doc);
    await waitFor(() => a.stateless.length === 1, { timeoutMs: 10_000, description: 'the arrival confirmation' });
    await testDb.pool.query('update items set deleted_at = now() where id = $1', [doc.docItemId]);

    appendValue(a.document, [{ type: 'p', children: [{ text: 'After being deleted.' }] }]);

    expect(await a.closed).toBe('forbidden');
    await settle();
    appendValue(a.document, [{ type: 'p', children: [{ text: 'One More.' }] }]);
    await settle();
    expect(a.stateless.length).toBe(1);
    const binary = await storedBinary(doc);
    const message = messages(a)[0];
    expect(message !== undefined && covers(message, binary)).toBe(true);
  }, 60_000);
});
