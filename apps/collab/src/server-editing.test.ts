import { DOC_MAX_BYTES, collabDocumentName } from '@physalis/contracts';
import type { CollabDocKey } from '@physalis/core';
import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { FakeCollabStore } from '../test-kit/fake-store.ts';
import { harness } from '../test-kit/harness.ts';
import { openTab, until, type Tab } from '../test-kit/tabs.ts';
import { appendValue, projectDocument, SERIALIZER_VERSION, stateFromMarkdown } from './projections.ts';
import { OperationNotStoredError } from './server.ts';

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
const markdownOf = (doc: Y.Doc) => projectDocument(doc).markdown;

function storedMarkdown(store: FakeCollabStore, key: CollabDocKey): string {
  const state = store.doc(key).state;
  if (state === null) return '';
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return markdownOf(doc);
  } finally {
    doc.destroy();
  }
}

describe('[collab:two-tabs-and-agent] two tabs and a direct operation converge', () => {
  it('[collab:two-tabs-and-agent] what each tab writes and the agent append reach both, the stored binary has everything and the projection gets published', async () => {
    const { port, store, server } = await servers.start();
    const doc = store.addDoc({ projectionMd: '# Plan' });
    const a = tab({ port, doc, token: store.addSession() });
    const b = tab({ port, doc, token: store.addSession() });
    await Promise.all([a.synced, b.synced]);
    expect(markdownOf(a.document)).toBe('# Plan\n');
    expect(store.count('materialize')).toBe(1);

    appendValue(a.document, paragraph('From tab A'));
    appendValue(b.document, paragraph('From tab B'));
    const operation = store.addOperation(doc, 'From the **agent**, about TASK-12.');
    expect(await server.applyOperation(doc, operation)).toEqual({ kind: 'applied' });

    const everything = (markdown: string) => ['# Plan', 'From tab A', 'From tab B', 'From the **agent**, about TASK-12.'].every((part) => markdown.includes(part));
    await until(() => everything(markdownOf(a.document)) && everything(markdownOf(b.document)), 'both tabs converge');
    await until(() => everything(storedMarkdown(store, doc)), 'the stored binary has everything');
    expect(markdownOf(a.document)).toBe(markdownOf(b.document));
    expect(store.statusOf(operation.id)).toBe('applied');
    await until(() => everything(store.doc(doc).projection?.markdown ?? ''), 'the projection is published');
    expect(store.doc(doc).projection).toMatchObject({ serializerVersion: SERIALIZER_VERSION, revision: store.doc(doc).revision });
  });

  it('[collab:two-tabs-and-agent] presence (awareness) passes between the tabs of the same doc and does not reach another doc', async () => {
    const { port, store } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Text' });
    const elsewhere = store.addDoc({ projectionMd: 'Another' });
    const a = tab({ port, doc, token: store.addSession() });
    const b = tab({ port, doc, token: store.addSession() });
    const c = tab({ port, doc: elsewhere, token: store.addSession() });
    await Promise.all([a.synced, b.synced, c.synced]);

    a.provider.setAwarenessField('user', { name: 'Ana' });

    const sees = (opened: Tab) => [...(opened.provider.awareness?.getStates().values() ?? [])].some((state) => JSON.stringify(state).includes('Ana'));
    await until(() => sees(b), "tab B sees A's presence");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(sees(c)).toBe(false);
    expect(store.stores.every((stored) => !JSON.stringify([...stored.state]).includes('Ana'))).toBe(true);
  });

  it('[collab:two-tabs-and-agent] an operation applied in memory that was not written is written again without repeating the text', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Beginning' });
    const operation = store.addOperation(doc, 'Only once.');

    store.failNext('store');
    await expect(server.applyOperation(doc, operation)).rejects.toBeInstanceOf(OperationNotStoredError);
    expect(store.statusOf(operation.id)).toBe('pending');

    expect(await server.applyOperation(doc, operation)).toEqual({ kind: 'applied' });
    expect(store.statusOf(operation.id)).toBe('applied');
    expect(storedMarkdown(store, doc).match(/Only once\./g)).toHaveLength(1);
  });
  it('[collab:two-tabs-and-agent] writing a binary equal to the stored one only marks the operation, without raising the revision or publishing again', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Beginning' });
    const operation = store.addOperation(doc, 'Text.');
    store.failNext('store');
    await expect(server.applyOperation(doc, operation)).rejects.toBeInstanceOf(OperationNotStoredError);
    const loaded = server.hocuspocus.documents.get(collabDocumentName(doc.workspaceId, doc.docItemId));
    if (loaded === undefined) throw new Error('doc not loaded');
    store.doc(doc).state = Y.encodeStateAsUpdate(loaded);
    const revision = store.doc(doc).revision;

    expect(await server.applyOperation(doc, operation)).toEqual({ kind: 'applied' });
    expect(store.statusOf(operation.id)).toBe('applied');
    expect(store.doc(doc).revision).toBe(revision);
    expect(store.count('publishProjection')).toBe(0);
  });

  it('[collab:two-tabs-and-agent] an agent edit replaces Section 1 on open tabs while leaving a tab edit in Section 2 intact', async () => {
    const { port, store, server } = await servers.start();
    const doc = store.addDoc({ projectionMd: '# Section 1\n\nOld sentence in section 1.\n\nRemovable passage.\n\n# Section 2\n\nBase of section 2.' });
    const a = tab({ port, doc, token: store.addSession() });
    const b = tab({ port, doc, token: store.addSession() });
    await Promise.all([a.synced, b.synced]);

    appendValue(a.document, paragraph('Human addition at the end'));
    const op = store.addEditOperation(doc, {
      mode: 'replace_text',
      edits: [
        { oldText: 'Old sentence in section 1.', newText: 'New sentence in section 1.', replaceAll: false },
        { oldText: '\n\nRemovable passage.', newText: '', replaceAll: false },
      ],
    });
    expect(await server.applyOperation(doc, op)).toEqual({ kind: 'applied' });

    const converged = (md: string) =>
      md.includes('New sentence in section 1.') &&
      !md.includes('Old sentence in section 1.') &&
      !md.includes('Removable passage.') &&
      md.includes('Human addition at the end');
    await until(() => converged(markdownOf(a.document)) && converged(markdownOf(b.document)), 'tabs converge after edit');
    expect(store.statusOf(op.id)).toBe('applied');

    const clear = store.addEditOperation(doc, { mode: 'replace_doc', contentMd: 'Fully replaced.' });
    store.failNext('store');
    await expect(server.applyOperation(doc, clear)).rejects.toBeInstanceOf(OperationNotStoredError);
    expect(await server.applyOperation(doc, clear)).toEqual({ kind: 'applied' });
    expect(storedMarkdown(store, doc)).toBe('Fully replaced.\n');

    expect(await server.applyOperation(doc, store.addEditOperation(doc, { mode: 'replace_doc', contentMd: '[ref]: https://x.test' }))).toEqual({
      kind: 'failed',
      code: 'invalid_content',
    });

    store.projectionLimit = DOC_MAX_BYTES;
    expect(await server.applyOperation(doc, store.addEditOperation(doc, { mode: 'replace_doc', contentMd: 'a'.repeat(DOC_MAX_BYTES + 1) }))).toEqual({
      kind: 'failed',
      code: 'too_big',
    });
  });
});

describe('[collab:size-limit] the doc size limit', () => {
  it('[collab:size-limit] a write above the limit does not write, closes the connections with too_big, refuses whoever arrives and releases the doc', async () => {
    const { port, store, server } = await servers.start();
    store.projectionLimit = 200;
    const doc = store.addDoc({ projectionMd: 'Short' });
    const name = collabDocumentName(doc.workspaceId, doc.docItemId);
    const a = tab({ port, doc, token: store.addSession() });
    await a.synced;
    const materialized = store.doc(doc).state;
    const operation = store.addOperation(doc, 'From the agent.');
    store.failNext('store');
    await expect(server.applyOperation(doc, operation)).rejects.toBeInstanceOf(OperationNotStoredError);
    const holder = await server.hocuspocus.openDirectConnection(name, doc);

    appendValue(a.document, paragraph('x'.repeat(300)));

    expect(await a.closed).toBe('too_big');
    expect(store.doc(doc).state).toEqual(materialized);
    expect(store.doc(doc).revision).toBe(1);
    expect(store.statusOf(operation.id)).toBe('too_big');
    expect(await tab({ port, doc, token: store.addSession() }).denied).toBe('too_big');
    expect(await server.applyOperation(doc, store.addOperation(doc, 'Afterwards.'))).toEqual({ kind: 'failed', code: 'too_big' });
    const storesAfter = store.count('store');
    appendValue(a.document, paragraph('more'));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(store.count('store')).toBe(storesAfter);

    await holder.disconnect();
    await until(() => server.hocuspocus.getDocumentsCount() === 0, 'the doc is released');
    expect(store.doc(doc).state).toEqual(materialized);
  });

  it('[collab:size-limit] an operation that would exceed the limit fails with too_big, without applying or writing', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('a'.repeat(DOC_MAX_BYTES - 10)) });
    const before = store.doc(doc).state;

    expect(await server.applyOperation(doc, store.addOperation(doc, 'b'.repeat(20)))).toEqual({ kind: 'failed', code: 'too_big' });
    expect(await server.applyOperation(doc, store.addOperation(doc, 'b'.repeat(5)))).toEqual({ kind: 'applied' });
    expect(store.stores.map((stored) => stored.appliedOperationIds.length)).toEqual([1]);
    expect(store.doc(doc).state).not.toEqual(before);
  }, 30_000);

  it('[collab:size-limit] an operation whose write is refused for size fails with too_big, and a doc that disappears closes the connections as forbidden', async () => {
    const { port, store, server } = await servers.start();
    store.projectionLimit = 100;
    const doc = store.addDoc({ projectionMd: 'Short' });
    expect(await server.applyOperation(doc, store.addOperation(doc, 'y'.repeat(150)))).toEqual({ kind: 'failed', code: 'too_big' });

    store.projectionLimit = DOC_MAX_BYTES;
    const gone = store.addDoc({ projectionMd: 'Will vanish' });
    const a = tab({ port, doc: gone, token: store.addSession() });
    await a.synced;
    const operation = store.addOperation(gone, 'From the agent.');
    store.docs.delete(gone.docItemId);
    appendValue(a.document, paragraph('No doc'));
    expect(await a.closed).toBe('forbidden');
    expect(await server.applyOperation(gone, operation)).toEqual({ kind: 'failed', code: 'doc_not_found' });
  });

  it('[collab:size-limit] if writing the failure of the operation also fails, the doc is refused the same way and the error goes to the log', async () => {
    const { port, store, server, log } = await servers.start();
    store.projectionLimit = 100;
    const doc = store.addDoc({ projectionMd: 'Short' });
    const a = tab({ port, doc, token: store.addSession() });
    await a.synced;
    const operation = store.addOperation(doc, 'From the agent.');
    store.failNext('store');
    await expect(server.applyOperation(doc, operation)).rejects.toBeInstanceOf(OperationNotStoredError);

    store.failNext('failOperation');
    appendValue(a.document, paragraph('z'.repeat(150)));

    expect(await a.closed).toBe('too_big');
    expect(store.statusOf(operation.id)).toBe('pending');
    expect(log.lines.map((line) => line.message)).toContain('operation failure was not stored');
  });
});
