import { COLLAB_STORED_TYPE, COLLAB_UNAVAILABLE_REASON, DOC_EDITOR_SCHEMA_VERSION, collabDocumentName } from '@physalis/contracts';
import type { CollabDocKey } from '@physalis/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { z } from 'zod';
import { withoutBlockIds } from '../test-kit/blocks.ts';
import { FakeCollabStore } from '../test-kit/fake-store.ts';
import { harness } from '../test-kit/harness.ts';
import { openTab, until, type Tab } from '../test-kit/tabs.ts';
import { rawState, V1_BLOCKS } from '../test-kit/v1-docs.ts';
import { blockIdProblems } from './block-ids.ts';
import { projectDocument, readValue, stateFromMarkdown } from './projections.ts';
import { CollabRejectionError, CollabUnavailableError, UPGRADE_BATCH } from './server.ts';

const Arrival = z.object({ type: z.string(), storedAt: z.string().nullable() });

const servers = harness();
const tabs: Tab[] = [];

function tab(options: Parameters<typeof openTab>[0]): Tab {
  const opened = openTab(options);
  tabs.push(opened);
  return opened;
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const opened of tabs.splice(0)) opened.destroy();
  await servers.stopAll();
});

function storedValue(store: FakeCollabStore, key: CollabDocKey) {
  const doc = new Y.Doc();
  try {
    const state = store.doc(key).state;
    if (state !== null) Y.applyUpdate(doc, state);
    return { value: readValue(doc), markdown: projectDocument(doc).markdown };
  } finally {
    doc.destroy();
  }
}

function addV1Doc(store: FakeCollabStore): CollabDocKey {
  return store.addDoc({ state: rawState(), schemaVersion: 1, projectionMd: 'v1' });
}

const v1Markdown = (() => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, rawState());
  return projectDocument(doc).markdown;
})();

describe('[collab:upgrade-on-load] the collab upgrades the doc on load, before the tab receives it', () => {
  it('[collab:upgrade-on-load] the v1 doc is upgraded and written at the current version before the tab receives the first sync', async () => {
    const { port, store, log } = await servers.start();
    const doc = addV1Doc(store);
    let storesAtSync = -1;
    const a = tab({ port, doc, token: store.addSession() });
    a.provider.on('synced', () => {
      storesAtSync = store.count('store');
    });
    await a.synced;

    expect(storesAtSync).toBe(1);
    expect(store.stores[0]).toMatchObject({ schemaVersion: DOC_EDITOR_SCHEMA_VERSION, appliedOperationIds: [], projectionMd: v1Markdown });
    expect(store.doc(doc)).toMatchObject({ schemaVersion: DOC_EDITOR_SCHEMA_VERSION, revision: 2 });
    expect(blockIdProblems(readValue(a.document))).toEqual([]);
    expect(readValue(a.document)).toEqual(storedValue(store, doc).value);
    expect(withoutBlockIds(readValue(a.document))).toEqual(V1_BLOCKS);
    expect(storedValue(store, doc).markdown).toBe(v1Markdown);
    expect(store.doc(doc).projection).toMatchObject({ revision: 2, markdown: v1Markdown });
    await until(() => a.stateless.length > 0, 'the arrival confirmation');
    const arrival = Arrival.parse(JSON.parse(a.stateless[0] ?? '{}'));
    expect(arrival.type).toBe(COLLAB_STORED_TYPE);
    expect(arrival.storedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(log.lines).toContainEqual({ level: 'info', message: 'doc upgraded to a newer schema version', fields: { schema_version: 1, schema_version_to: DOC_EDITOR_SCHEMA_VERSION } });
    expect(JSON.stringify(log.lines)).not.toContain('Title');
  });

  it('[collab:upgrade-on-load] a v1 doc that already had an id on every block only writes the version, without raising the revision or publishing again', async () => {
    const { port, store } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('# Already right\n\nText.'), schemaVersion: 1 });
    const a = tab({ port, doc, token: store.addSession() });
    await a.synced;

    expect(store.count('store')).toBe(1);
    expect(store.doc(doc)).toMatchObject({ schemaVersion: DOC_EDITOR_SCHEMA_VERSION, revision: 1, projection: null });
  });

  it('[collab:upgrade-on-load] an operation on a doc that disappeared before the load fails with doc_not_found, not with apply_failed', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('Some.'), visible: false });
    expect(await server.applyOperation(doc, store.addOperation(doc, 'x'))).toEqual({ kind: 'failed', code: 'doc_not_found' });
  });

  it('[collab:upgrade-on-load] the doc already at the current version, with an id on every block, writes nothing on load', async () => {
    const { port, store } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('# Current\n\nText.') });
    const a = tab({ port, doc, token: store.addSession() });
    await a.synced;
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(store.count('store')).toBe(0);
    expect(store.doc(doc).revision).toBe(1);
    await until(() => a.stateless.length > 0, 'the arrival confirmation');
    expect(JSON.parse(a.stateless[0] ?? '{}')).toMatchObject({ storedAt: null });
  });

  it('[collab:upgrade-on-load] a write failure during the upgrade makes the load fail with the transient reason; a new attempt from the tab upgrades and writes', async () => {
    const { port, store, server, log } = await servers.start();
    const doc = addV1Doc(store);
    store.failNext('store');

    const failed = server.keep(doc);
    await expect(failed).rejects.toBeInstanceOf(CollabUnavailableError);
    await expect(failed).rejects.toMatchObject({ reason: COLLAB_UNAVAILABLE_REASON });
    await expect(failed).rejects.not.toBeInstanceOf(CollabRejectionError);
    expect(server.hocuspocus.getDocumentsCount()).toBe(0);
    expect(store.doc(doc)).toMatchObject({ schemaVersion: 1, revision: 1 });
    expect(log.lines).toContainEqual({ level: 'error', message: 'doc load failed', fields: { error_type: 'FakeDatabaseError' } });

    store.failNext('store');
    const token = store.addSession();
    const first = tab({ port, doc, token });
    expect(await first.denied).toBe(COLLAB_UNAVAILABLE_REASON);
    expect(readValue(first.document)).toEqual([]);
    expect(store.doc(doc).schemaVersion).toBe(1);
    first.destroy();
    const a = tab({ port, doc, token });
    await a.synced;
    expect(store.count('store')).toBe(3);
    expect(store.doc(doc).schemaVersion).toBe(DOC_EDITOR_SCHEMA_VERSION);
    expect(blockIdProblems(readValue(a.document))).toEqual([]);
  });

  it('[collab:upgrade-on-load] the database being down during the load or the authentication also sends the transient reason', async () => {
    const { port, store } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('Text.') });
    store.failNext('load');
    expect(await tab({ port, doc, token: store.addSession() }).denied).toBe(COLLAB_UNAVAILABLE_REASON);
    store.failNext('authorize');
    expect(await tab({ port, doc, token: store.addSession() }).denied).toBe(COLLAB_UNAVAILABLE_REASON);
    expect(await tab({ port, doc, token: 'does-not-exist' }).denied).toBe('forbidden');
  });

  it('[collab:upgrade-on-load] an upgrade that would exceed the limit does not lock the doc: it opens as it was, without the ids, at the stored version', async () => {
    const { port, store, log } = await servers.start();
    const big = addV1Doc(store);
    const before = storedValue(store, big);
    store.projectionLimit = 10;
    const a = tab({ port, doc: big, token: store.addSession() });
    await a.synced;

    expect(withoutBlockIds(readValue(a.document))).toEqual(V1_BLOCKS);
    expect(blockIdProblems(readValue(a.document)).length).toBeGreaterThan(0);
    expect(store.doc(big)).toMatchObject({ schemaVersion: 1, revision: 1 });
    expect(storedValue(store, big)).toEqual(before);
    const warning = log.lines.find((line) => line.message === 'schema upgrade would exceed the limit; the doc opens without upgrading');
    expect(Object.keys(warning?.fields ?? {})).toEqual(['schema_version', 'state_bytes']);
    expect(warning?.fields['schema_version']).toBe(1);
    expect(typeof warning?.fields['state_bytes']).toBe('number');

    store.projectionLimit = Number.MAX_SAFE_INTEGER;
    a.document.get('content', Y.XmlText).insert(0, 'x');
    await until(() => store.stores.some((stored) => stored.schemaVersion === 1), 'the save of the edit');
    expect(store.doc(big).schemaVersion).toBe(1);
  });

  it('[collab:upgrade-on-load] an upgrade whose doc disappears at the write refuses the load', async () => {
    const { store, server } = await servers.start();
    const gone = addV1Doc(store);
    vi.spyOn(store, 'store').mockResolvedValueOnce({ kind: 'not_found' });
    const refused = server.keep(gone);
    await expect(refused).rejects.toBeInstanceOf(CollabRejectionError);
    await expect(refused).rejects.toMatchObject({ reason: 'forbidden' });
    expect(server.hocuspocus.getDocumentsCount()).toBe(0);
  });

  it('[collab:upgrade-on-load] the doc at the current version with a block without an id (or with a repeated id) is repaired and written', async () => {
    const { port, store, log } = await servers.start();
    const broken = rawState([
      { type: 'p', id: 'dup', children: [{ text: 'one' }] },
      { type: 'p', id: 'dup', children: [{ text: 'two' }] },
      { type: 'p', children: [{ text: 'three' }] },
    ]);
    const doc = store.addDoc({ state: broken });
    const a = tab({ port, doc, token: store.addSession() });
    await a.synced;

    expect(store.count('store')).toBe(1);
    expect(store.stores[0]?.schemaVersion).toBe(DOC_EDITOR_SCHEMA_VERSION);
    expect(blockIdProblems(storedValue(store, doc).value)).toEqual([]);
    expect(blockIdProblems(readValue(a.document))).toEqual([]);
    expect(readValue(a.document)[0]?.['id']).toBe('dup');
    expect(log.lines).toContainEqual({ level: 'warn', message: 'block id repaired on load', fields: { schema_version: DOC_EDITOR_SCHEMA_VERSION } });
  });

  it('[collab:upgrade-on-load] the agent operation on a v1 doc is applied after the upgrade, with an id on its blocks too', async () => {
    const { store, server } = await servers.start();
    const doc = addV1Doc(store);
    const operation = store.addOperation(doc, '## Of the agent\n\n* item');

    expect(await server.applyOperation(doc, operation)).toEqual({ kind: 'applied' });
    expect(store.stores.map((stored) => stored.appliedOperationIds)).toEqual([[], [operation.id]]);
    expect(store.stores.map((stored) => stored.schemaVersion)).toEqual([DOC_EDITOR_SCHEMA_VERSION, DOC_EDITOR_SCHEMA_VERSION]);
    const { value, markdown } = storedValue(store, doc);
    expect(markdown).toBe(`${v1Markdown}\n## Of the agent\n\n* item\n`);
    expect(blockIdProblems(value)).toEqual([]);
    expect(store.statusOf(operation.id)).toBe('applied');
  });

  it('[collab:upgrade-on-load] on a doc of a newer version, the operation fails with apply_failed and the log carries only the version', async () => {
    const { store, server, log } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('From the future.'), schemaVersion: DOC_EDITOR_SCHEMA_VERSION + 1 });
    const operation = store.addOperation(doc, 'From the agent.');

    expect(await server.applyOperation(doc, operation)).toEqual({ kind: 'failed', code: 'apply_failed' });
    expect(store.count('store')).toBe(0);
    expect(server.hocuspocus.getDocumentsCount()).toBe(0);
    expect(log.lines).toContainEqual({
      level: 'warn',
      message: 'operation on a doc with a newer schema',
      fields: { schema_version: DOC_EDITOR_SCHEMA_VERSION + 1, schema_version_supported: DOC_EDITOR_SCHEMA_VERSION },
    });
    expect(JSON.stringify(log.lines)).not.toContain('future');

    const vanishing = store.addDoc({ state: stateFromMarkdown('Some.'), schemaVersion: DOC_EDITOR_SCHEMA_VERSION + 1 });
    const loadOnce = store.load.bind(store);
    vi.spyOn(store, 'load').mockImplementationOnce(loadOnce).mockResolvedValueOnce(null);
    expect(await server.applyOperation(vanishing, store.addOperation(vanishing, 'x'))).toEqual({ kind: 'failed', code: 'apply_failed' });
    expect(log.lines.at(-1)?.fields).toEqual({ schema_version: null, schema_version_supported: DOC_EDITOR_SCHEMA_VERSION });
  });
});

describe('[collab:schema-sweep] the sweep upgrades the old docs (fake store)', () => {
  it('[collab:schema-sweep] upgrades every doc below the current version, in batches, one at a time, and releases each one; running it again writes nothing', async () => {
    const { store, server } = await servers.start();
    const old = Array.from({ length: UPGRADE_BATCH + 1 }, () => addV1Doc(store));
    const current = store.addDoc({ state: stateFromMarkdown('Current.') });
    const fresh = store.addDoc({ projectionMd: 'No binary', schemaVersion: 1 });

    await server.upgradeStale();

    for (const key of old) expect(store.doc(key).schemaVersion).toBe(DOC_EDITOR_SCHEMA_VERSION);
    expect(blockIdProblems(storedValue(store, old[UPGRADE_BATCH] ?? current).value)).toEqual([]);
    expect(store.doc(current).revision).toBe(1);
    expect(store.doc(fresh)).toMatchObject({ state: null, schemaVersion: 1 });
    expect(store.count('staleSchemas')).toBe(3);
    expect(server.hocuspocus.getDocumentsCount()).toBe(0);

    const storesBefore = store.count('store');
    await server.upgradeStale();
    expect(store.count('store')).toBe(storesBefore);
  });

  it('[collab:schema-sweep] a doc that fails goes to the log and the sweep carries on; a read that fails stops the sweep', async () => {
    const { store, server, log } = await servers.start();
    const first = addV1Doc(store);
    const second = addV1Doc(store);
    store.failNext('store');

    await server.upgradeStale();
    const versions = [store.doc(first).schemaVersion, store.doc(second).schemaVersion].sort();
    expect(versions).toEqual([1, DOC_EDITOR_SCHEMA_VERSION]);
    expect(log.lines).toContainEqual({ level: 'warn', message: 'doc was not upgraded to the newer schema version in the sweep', fields: { error_type: 'CollabUnavailableError' } });

    store.failNext('staleSchemas');
    await server.upgradeStale();
    expect(log.lines).toContainEqual({ level: 'error', message: 'schema sweep could not read the docs', fields: { error_type: 'FakeDatabaseError' } });
    await server.upgradeStale();
    expect([store.doc(first).schemaVersion, store.doc(second).schemaVersion]).toEqual([DOC_EDITOR_SCHEMA_VERSION, DOC_EDITOR_SCHEMA_VERSION]);
  });

  it('[collab:schema-sweep] the doc that was already loaded (a tab holds it) is not released by the sweep', async () => {
    const { port, store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('Open.') });
    const a = tab({ port, doc, token: store.addSession() });
    await a.synced;
    await until(() => server.hocuspocus.getDocumentsCount() === 1, 'the doc is loaded');
    store.doc(doc).schemaVersion = 1;

    await server.upgradeStale();
    expect(server.hocuspocus.getDocumentsCount()).toBe(1);
    expect(server.hocuspocus.documents.has(collabDocumentName(doc.workspaceId, doc.docItemId))).toBe(true);
  });

  it('[collab:schema-sweep] stops when close() starts', async () => {
    const { store, server } = await servers.start();
    const doc = addV1Doc(store);
    const listed = store.staleSchemas.bind(store);
    vi.spyOn(store, 'staleSchemas').mockImplementationOnce(async (input) => {
      const keys = await listed(input);
      void server.close(2000);
      return keys;
    });

    await server.upgradeStale();
    expect(store.doc(doc).schemaVersion).toBe(1);
    expect(store.count('load')).toBe(0);
    await server.upgradeStale();
    expect(store.count('staleSchemas')).toBe(1);
  });
});

function barrier() {
  let open: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}

function holdFirstStore(store: FakeCollabStore) {
  const gate = barrier();
  const arrived = barrier();
  const original = store.store.bind(store);
  vi.spyOn(store, 'store').mockImplementationOnce(async (input) => {
    arrived.open();
    await gate.wait;
    return original(input);
  });
  return { arrived: arrived.wait, release: gate.open };
}

describe('[collab:sweep-no-race] the sweep does not release a doc that someone else picked up midway', () => {
  it('[collab:sweep-no-race] sweep and agent operation on the same doc: the operation applies, without doc_not_found, and the doc stays loaded', async () => {
    const { store, server } = await servers.start();
    const doc = addV1Doc(store);
    const operation = store.addOperation(doc, 'From the agent.');
    const held = holdFirstStore(store);

    const sweeping = server.upgradeStale();
    await held.arrived;
    const applying = server.applyOperation(doc, operation);
    held.release();
    await sweeping;

    expect(await applying).toEqual({ kind: 'applied' });
    expect(store.statusOf(operation.id)).toBe('applied');
    expect(storedValue(store, doc).markdown).toContain('From the agent.');
    expect(server.hocuspocus.documents.has(collabDocumentName(doc.workspaceId, doc.docItemId))).toBe(true);
  });

  it('[collab:sweep-no-race] sweep and a tab that connects: the doc keeps ownership after the tab leaves and only unloads when idle', async () => {
    let clock = 1_000_000;
    const idleUnloadMs = 600_000;
    const { port, store, server } = await servers.start({ now: () => clock, idleUnloadMs });
    const doc = addV1Doc(store);
    const name = collabDocumentName(doc.workspaceId, doc.docItemId);
    const held = holdFirstStore(store);

    const a = tab({ port, doc, token: store.addSession() });
    await held.arrived;
    const sweeping = server.upgradeStale();
    await until(() => store.count('staleSchemas') === 1, 'the sweep lists the doc');
    await new Promise((resolve) => setImmediate(resolve));
    held.release();
    await sweeping;
    await a.synced;
    expect(blockIdProblems(readValue(a.document))).toEqual([]);

    a.destroy();
    await until(() => server.hocuspocus.documents.get(name)?.getConnectionsCount() === 1, "only the server's ownership remains");
    await server.sweep();
    expect(server.hocuspocus.documents.has(name)).toBe(true);

    clock += idleUnloadMs;
    await server.sweep();
    await until(() => !server.hocuspocus.documents.has(name), 'the idle doc unloads');
  });
});
