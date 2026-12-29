import { createServer } from 'node:http';
import { Document } from '@hocuspocus/server';
import { collabDocumentName } from '@physalis/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { harness, httpGet, memoryLog, upgradeStatus } from '../test-kit/harness.ts';
import { ORIGIN, openTab, until, type Tab } from '../test-kit/tabs.ts';
import { appendValue, projectDocument, stateFromMarkdown } from './projections.ts';
import { errorTypeOf } from './log.ts';
import { createCollabServer, MAX_DEBOUNCE_MS, SWEEP_EVERY_MS } from './server.ts';
import { FakeCollabStore } from '../test-kit/fake-store.ts';

const servers = harness();
const tabs: Tab[] = [];
const IDLE_MS = 600_000;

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

function storedText(store: FakeCollabStore, key: Parameters<FakeCollabStore['doc']>[0]): string {
  const state = store.doc(key).state;
  const doc = new Y.Doc();
  try {
    if (state !== null) Y.applyUpdate(doc, state);
    return projectDocument(doc).markdown;
  } finally {
    doc.destroy();
  }
}

describe('[collab:unload-and-shutdown] idleness, shutdown and the HTTP routes', () => {
  it('[collab:unload-and-shutdown] the doc stays loaded after the last tab and, idle for 10 min, writes the dirty state and is released', async () => {
    let clock = 1_000_000;
    const { port, store, server } = await servers.start({ now: () => clock, idleUnloadMs: IDLE_MS, debounceMs: 60_000 });
    expect(MAX_DEBOUNCE_MS).toBe(10_000);
    const doc = store.addDoc({ projectionMd: 'Beginning' });
    const a = tab({ port, doc, token: store.addSession() });
    await a.synced;
    appendValue(a.document, paragraph('Dirty'));
    await until(() => server.hocuspocus.documents.size === 1 && store.count('store') === 0, 'the change arrives without saving');
    await new Promise((resolve) => setTimeout(resolve, 50));
    a.destroy();
    await new Promise((resolve) => setTimeout(resolve, 100));

    clock += IDLE_MS - 1;
    await server.sweep();
    expect(server.hocuspocus.getDocumentsCount()).toBe(1);

    clock += 1;
    await server.sweep();
    await until(() => server.hocuspocus.getDocumentsCount() === 0, 'the doc is released');
    expect(storedText(store, doc)).toContain('Dirty');
  });

  it('[collab:unload-and-shutdown] the doc loaded by an operation is also released when idle, without writing what did not change; with a tab open, never', async () => {
    let clock = 0;
    const { port, store, server } = await servers.start({ now: () => clock, idleUnloadMs: IDLE_MS });
    const idle = store.addDoc({ projectionMd: 'Idle' });
    const busy = store.addDoc({ projectionMd: 'Open' });
    await server.keep(idle);
    await server.keep(idle);
    const a = tab({ port, doc: busy, token: store.addSession() });
    await a.synced;

    clock += IDLE_MS;
    await server.sweep();

    await until(() => server.hocuspocus.getDocumentsCount() === 1, 'only the idle doc is released');
    expect(store.count('store')).toBe(0);
  });

  it('[collab:unload-and-shutdown] the idle check runs on its own at the interval', async () => {
    let clock = 0;
    const { store, server } = await servers.start({ now: () => clock, idleUnloadMs: IDLE_MS, sweepEveryMs: 20 });
    expect(SWEEP_EVERY_MS).toBe(30_000);
    await server.keep(store.addDoc({ projectionMd: 'x' }));
    clock += IDLE_MS;
    await until(() => server.hocuspocus.getDocumentsCount() === 0, 'the automatic round releases the doc');
  });

  it('[collab:unload-and-shutdown] shutdown writes the dirty docs before closing, drops the tabs and releases everything', async () => {
    const { port, store, server } = await servers.start({ debounceMs: 60_000 });
    const doc = store.addDoc({ projectionMd: 'Beginning' });
    const a = tab({ port, doc, token: store.addSession() });
    await a.synced;
    appendValue(a.document, paragraph('Before shutting down'));
    await until(() => projectDocument(server.hocuspocus.documents.values().next().value ?? new Y.Doc()).markdown.includes('Before shutting down'), 'the change reaches the server');
    expect(store.count('store')).toBe(0);

    await server.close(2000);

    expect(storedText(store, doc)).toContain('Before shutting down');
    expect(server.hocuspocus.getDocumentsCount()).toBe(0);
    expect(await httpGet(port, '/health').catch((error: unknown) => (error instanceof Error ? error.name : 'error'))).toBe('Error');
  });

  it('[collab:unload-and-shutdown] /health gives 200 with the database and the queue up and 503 without one of them; other paths and methods give 404, and so does the upgrade outside /collab', async () => {
    let queueHealthy = true;
    const { port, store } = await servers.start({ health: () => Promise.resolve(queueHealthy) });

    expect(await httpGet(port, '/health')).toEqual({ status: 200, body: '{"status":"ok"}' });
    store.healthy = false;
    expect(await httpGet(port, '/health')).toEqual({ status: 503, body: '{"status":"unavailable"}' });
    store.healthy = true;
    queueHealthy = false;
    expect((await httpGet(port, '/health')).status).toBe(503);
    expect((await httpGet(port, '/health', 'POST')).status).toBe(404);
    expect((await httpGet(port, '/collab')).status).toBe(404);
    expect((await httpGet(port, '/')).status).toBe(404);
    expect(await upgradeStatus(port, '/other', { Origin: ORIGIN })).toBe(404);
    expect(await upgradeStatus(port, '/collab/x', { Origin: ORIGIN })).toBe(404);
    expect(store.calls).toEqual([]);
  });

  it('[collab:unload-and-shutdown] starting on a busy port fails', async () => {
    const busy = createServer();
    await new Promise<void>((resolve) => busy.listen(0, '127.0.0.1', resolve));
    const address = busy.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const server = createCollabServer({
      store: new FakeCollabStore(),
      allowedOrigins: [ORIGIN],
      debounceMs: 30,
      idleUnloadMs: IDLE_MS,
      health: () => Promise.resolve(true),
      log: memoryLog(),
    });
    try {
      await expect(server.listen(port, '127.0.0.1')).rejects.toMatchObject({ code: 'EADDRINUSE' });
    } finally {
      await server.close(100);
      await new Promise((resolve) => busy.close(resolve));
    }
  });

  it('[collab:unload-and-shutdown] on startup, the lagging projection is rebuilt from the stored binary; a doc without a binary or that is gone is skipped', async () => {
    const store = new FakeCollabStore();
    const behind = store.addDoc({ state: stateFromMarkdown('# Saved'), revision: 3 });
    const gone = store.addDoc({ state: stateFromMarkdown('# Gone'), revision: 2 });
    const withoutBinary = store.addDoc({ projectionMd: 'No binary' });
    store.doc(gone).visible = false;
    const { server } = await servers.start({ store });
    expect(await store.staleProjections()).toEqual([behind, gone]);
    store.staleProjections = () => Promise.resolve([behind, withoutBinary, gone]);

    await server.republishStale();

    expect(store.doc(behind).projection).toMatchObject({ revision: 3, markdown: '# Saved\n', blocks: [{ type: 'h1', children: [{ text: 'Saved' }] }] });
    expect(store.doc(gone).projection).toBeNull();
    expect(store.doc(withoutBinary).projection).toBeNull();
  });

  it('[collab:unload-and-shutdown] a failure to publish the projection only goes to the log, and a failing write leaves the doc dirty for the next one', async () => {
    const { port, store, server, log } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Beginning' });
    const a = tab({ port, doc, token: store.addSession() });
    await a.synced;

    store.failNext('publishProjection');
    appendValue(a.document, paragraph('One'));
    await until(() => storedText(store, doc).includes('One'), 'the save');
    store.failNext('store');
    appendValue(a.document, paragraph('Two'));
    await until(() => log.lines.some((line) => line.message === 'doc write failed'), 'the save fails');
    appendValue(a.document, paragraph('Three'));
    await until(() => storedText(store, doc).includes('Two') && storedText(store, doc).includes('Three'), 'the next save carries everything');

    expect(log.lines.filter((line) => line.level === 'error').map((line) => [line.message, line.fields])).toEqual([
      ['projection publish failed', { error_type: 'FakeDatabaseError' }],
      ['doc write failed', { error_type: 'FakeDatabaseError' }],
    ]);
    expect(JSON.stringify(log.lines)).not.toMatch(/One|Two|Three|Beginning/);
    expect(server.hocuspocus.getDocumentsCount()).toBe(1);
  });

  it('[collab:unload-and-shutdown] the notices from a doc that was already released (change, disconnect, write) do nothing', async () => {
    const { store, server } = await servers.start();
    const orphan = new Document('none');
    const payload = {
      instance: server.hocuspocus,
      context: {},
      document: orphan,
      documentName: 'none',
      requestHeaders: {},
      requestParameters: new URLSearchParams(),
      socketId: 'test',
      clientsCount: 0,
    };
    await server.hocuspocus.hooks('onChange', { ...payload, update: new Uint8Array(), transactionOrigin: null });
    await server.hocuspocus.hooks('onDisconnect', payload);
    await server.hocuspocus.hooks('onStoreDocument', payload);
    expect(store.calls).toEqual([]);
    orphan.destroy();
  });

  it('[collab:unload-and-shutdown] a doc held by another direct connection: the idle sweep does not release it, and shutdown waits only until the timeout', async () => {
    let clock = 0;
    const { store, server } = await servers.start({ now: () => clock, idleUnloadMs: IDLE_MS });
    const doc = store.addDoc({ projectionMd: 'Held' });
    const holder = await server.hocuspocus.openDirectConnection(collabDocumentName(doc.workspaceId, doc.docItemId), doc);

    clock += IDLE_MS;
    await server.sweep();
    expect(server.hocuspocus.getDocumentsCount()).toBe(1);

    const started = Date.now();
    await server.close(80);
    expect(Date.now() - started).toBeGreaterThanOrEqual(60);
    expect(server.hocuspocus.getDocumentsCount()).toBe(1);
    await holder.disconnect();
    expect(server.hocuspocus.getDocumentsCount()).toBe(0);
  });

  it('[collab:unload-and-shutdown] an operation on a doc that was released midway fails with doc_not_found', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Released' });
    const name = collabDocumentName(doc.workspaceId, doc.docItemId);
    await server.keep(doc);
    await server.hocuspocus.hooks('afterUnloadDocument', { instance: server.hocuspocus, documentName: name });

    expect(await server.applyOperation(doc, store.addOperation(doc, 'Text.'))).toEqual({ kind: 'failed', code: 'doc_not_found' });
  });

  it('[collab:unload-and-shutdown] the log carries only the error type, even when it is not an Error', () => {
    expect(errorTypeOf(new TypeError('postgres://user:password@host'))).toBe('TypeError');
    expect(errorTypeOf('loose text')).toBe('string');
  });
});

