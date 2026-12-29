import { DOC_MAX_BYTES, JOB_PAYLOAD_VERSION, type DocOperationError } from '@physalis/contracts';
import type { CollabDocKey, CollabPendingOperation, JobContext } from '@physalis/core';
import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { FakeCollabStore } from '../test-kit/fake-store.ts';
import { harness, memoryLog } from '../test-kit/harness.ts';
import { openTab, type Tab } from '../test-kit/tabs.ts';
import { createDocOpsHandler } from './operations.ts';
import { projectDocument } from './projections.ts';
import { CollabUnavailableError, type OperationOutcome } from './server.ts';

const servers = harness();
const tabs: Tab[] = [];

afterEach(async () => {
  for (const opened of tabs.splice(0)) opened.destroy();
  await servers.stopAll();
});

function context(lastAttempt = false): JobContext {
  return { jobId: 'job-1', queue: 'doc-ops', attempt: lastAttempt ? 6 : 1, lastAttempt, signal: new AbortController().signal, log: memoryLog() };
}

function payload(doc: CollabDocKey, operation: CollabPendingOperation) {
  return { version: JOB_PAYLOAD_VERSION, workspaceId: doc.workspaceId, docItemId: doc.docItemId, operationId: operation.id };
}

function storedMarkdown(store: FakeCollabStore, doc: CollabDocKey): string {
  const state = store.doc(doc).state;
  const ydoc = new Y.Doc();
  try {
    if (state !== null) Y.applyUpdate(ydoc, state);
    return projectDocument(ydoc).markdown;
  } finally {
    ydoc.destroy();
  }
}

describe('[collab:operations-in-order] the doc-ops handler drains the doc in order', () => {
  it('[collab:operations-in-order] the job applies the pending operations up to its own, in order, and an already applied one is skipped without writing again', async () => {
    const { store, server, log } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Beginning' });
    const first = store.addOperation(doc, 'First.');
    const second = store.addOperation(doc, 'Second.');
    const third = store.addOperation(doc, 'Third.');
    const handler = createDocOpsHandler({ store, server, log });

    expect(await handler.execute(payload(doc, second), context())).toBe('done');

    expect(storedMarkdown(store, doc)).toBe('Beginning\n\nFirst.\n\nSecond.\n');
    expect([first, second, third].map((operation) => store.statusOf(operation.id))).toEqual(['applied', 'applied', 'pending']);
    const stores = store.count('store');
    expect(await handler.execute(payload(doc, first), context())).toBe('done');
    expect(await handler.execute(payload(doc, second), context())).toBe('done');
    expect(store.count('store')).toBe(stores);

    expect(await handler.execute(payload(doc, third), context())).toBe('done');
    expect(storedMarkdown(store, doc)).toBe('Beginning\n\nFirst.\n\nSecond.\n\nThird.\n');
    expect(handler.queue).toBe('doc-ops');
  });

  it('[collab:operations-in-order] Markdown that does not become a block fails with invalid_content and does not block the following ones', async () => {
    const { store, server, log } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Beginning' });
    const invalid = store.addOperation(doc, '[ref]: https://example.test');
    const valid = store.addOperation(doc, 'Valid.');

    await createDocOpsHandler({ store, server, log }).execute(payload(doc, valid), context());

    expect(store.statusOf(invalid.id)).toBe('invalid_content');
    expect(store.statusOf(valid.id)).toBe('applied');
    expect(storedMarkdown(store, doc)).toBe('Beginning\n\nValid.\n');
  });

  it('[collab:operations-in-order] edit operations replace or delete text in order and persist permanent failures without blocking later ops', async () => {
    const { store, server, log } = await servers.start();
    const doc = store.addDoc({ projectionMd: '# Section 1\n\nThe old sentence.\n\nRemove.\n\n# Section 2\n\nIntact.' });
    const editOk = store.addEditOperation(doc, {
      mode: 'replace_text',
      edits: [
        { oldText: 'The old sentence.', newText: 'Updated sentence.', replaceAll: false },
        { oldText: '\n\nRemove.', newText: '', replaceAll: false },
      ],
    });
    const editMissing = store.addEditOperation(doc, {
      mode: 'replace_text',
      edits: [{ oldText: 'absent', newText: 'x', replaceAll: false }],
    });
    const editTooBig = store.addEditOperation(doc, {
      mode: 'replace_doc',
      contentMd: 'a'.repeat(DOC_MAX_BYTES),
    });
    const appendAfter = store.addOperation(doc, 'Final.');

    expect(await createDocOpsHandler({ store, server, log }).execute(payload(doc, appendAfter), context())).toBe('done');

    expect(store.statusOf(editOk.id)).toBe('applied');
    expect(store.statusOf(editMissing.id)).toBe('text_not_found');
    expect(store.statusOf(editTooBig.id)).toBe('too_big');
    expect(store.statusOf(appendAfter.id)).toBe('applied');
    expect(storedMarkdown(store, doc)).toBe('# Section 1\n\nUpdated sentence.\n\n# Section 2\n\nIntact.\n\nFinal.\n');
  });

  it('[collab:operations-in-order] a doc that is gone, archived or deleted: the pending operations up to the one of this job fail with doc_not_found, without opening the doc', async () => {
    const { store, server, log } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Archived', visible: false });
    const first = store.addOperation(doc, 'One.');
    const second = store.addOperation(doc, 'Two.');
    const third = store.addOperation(doc, 'Three.');

    await createDocOpsHandler({ store, server, log }).execute(payload(doc, second), context());

    expect([first, second, third].map((operation) => store.statusOf(operation.id))).toEqual(['doc_not_found', 'doc_not_found', 'pending']);
    expect(server.hocuspocus.getDocumentsCount()).toBe(0);
    expect(store.count('store')).toBe(0);
  });

  it('[collab:operations-in-order] each server failure becomes its code on the operation (too_big, doc_not_found, invalid_content)', async () => {
    const store = new FakeCollabStore();
    const doc = store.addDoc({ projectionMd: 'x' });
    const codes: DocOperationError[] = ['too_big', 'doc_not_found', 'invalid_content'];
    const operations = codes.map((code) => store.addOperation(doc, code));
    const outcomes = new Map<string, OperationOutcome>(operations.map((operation, index) => [operation.id, { kind: 'failed', code: codes[index] ?? 'too_big' }]));
    const server = {
      applyOperation: (_doc: CollabDocKey, operation: CollabPendingOperation) => Promise.resolve(outcomes.get(operation.id) ?? { kind: 'applied' as const }),
      closeDoc: () => Promise.resolve(),
    };
    const last = operations.at(-1);
    if (last === undefined) throw new Error('no operations');

    await createDocOpsHandler({ store, server, log: memoryLog() }).execute(payload(doc, last), context());

    expect(operations.map((operation) => store.statusOf(operation.id))).toEqual(codes);
  });

  it('[collab:operations-in-order] an infrastructure error throws so pg-boss retries; on the last attempt the operation becomes apply_failed', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Beginning' });
    const operation = store.addOperation(doc, 'Text.');
    const log = memoryLog();
    const handler = createDocOpsHandler({ store, server, log });

    store.failNext('pendingOperations');
    await expect(handler.execute(payload(doc, operation), context())).rejects.toThrow('database down');
    expect(store.statusOf(operation.id)).toBe('pending');

    store.failNext('load');
    await expect(handler.execute(payload(doc, operation), context(true))).rejects.toThrow('database down');
    expect(store.statusOf(operation.id)).toBe('apply_failed');
    expect(log.lines.map((line) => line.message)).toEqual(['doc operation was not applied']);

    const other = store.addOperation(doc, 'Other.');
    store.failNext('pendingOperations');
    store.failNext('failOperation');
    await expect(handler.execute(payload(doc, other), context(true))).rejects.toThrow('database down');
    expect(store.statusOf(other.id)).toBe('pending');
    expect(log.lines.map((line) => line.message).slice(1)).toEqual(['doc operation was not applied', 'operation failure was not stored']);
    expect(JSON.stringify(log.lines)).not.toContain('Text.');
  });

  it('[collab:operations-in-order] a doc that disappears between the check and the load fails with doc_not_found; a database that drops during the load throws', async () => {
    const { store, server, log } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Beginning' });
    const operation = store.addOperation(doc, 'Text.');
    const handler = createDocOpsHandler({ store, server, log });
    const load = store.load.bind(store);
    let calls = 0;
    store.load = (key) => {
      calls += 1;
      if (calls === 2) store.doc(doc).visible = false;
      return load(key);
    };

    await handler.execute(payload(doc, operation), context());
    expect(store.statusOf(operation.id)).toBe('doc_not_found');

    store.doc(doc).visible = true;
    const next = store.addOperation(doc, 'More.');
    calls = 0;
    store.load = (key) => {
      calls += 1;
      if (calls === 2) store.failNext('load');
      return load(key);
    };
    await expect(handler.execute(payload(doc, next), context())).rejects.toBeInstanceOf(CollabUnavailableError);
    expect(store.statusOf(next.id)).toBe('pending');
  });
});

function closing(doc: CollabDocKey) {
  return { version: JOB_PAYLOAD_VERSION, workspaceId: doc.workspaceId, docItemId: doc.docItemId, operationId: null };
}

describe('[collab:close-doc-job] the doc-ops job without an operation closes the doc that left reading', () => {
  it('[collab:close-doc-job] with the doc out of reach, the open tabs drop with forbidden, nothing is written and the pending operations fail with doc_not_found', async () => {
    const { store, server, log, port } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Open' });
    const token = store.addSession();
    const first = openTab({ port, doc, token });
    const second = openTab({ port, doc, token });
    tabs.push(first, second);
    await Promise.all([first.synced, second.synced]);
    const pending = store.addOperation(doc, 'Pending.');
    const stores = store.count('store');

    store.doc(doc).visible = false;
    expect(await createDocOpsHandler({ store, server, log }).execute(closing(doc), context())).toBe('done');

    expect(await first.closed).toBe('forbidden');
    expect(await second.closed).toBe('forbidden');
    expect(store.statusOf(pending.id)).toBe('doc_not_found');
    expect(store.count('store')).toBe(stores);
    await server.closeDoc(doc);
    expect(store.count('store')).toBe(stores);
  });

  it('[collab:close-doc-job] a doc restored in the meantime is left as it is, and a doc that is not loaded has nothing to close', async () => {
    const { store, server, log, port } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Restored' });
    const token = store.addSession();
    const open = openTab({ port, doc, token });
    tabs.push(open);
    await open.synced;
    const pending = store.addOperation(doc, 'Still valid.');
    const handler = createDocOpsHandler({ store, server, log });

    expect(await handler.execute(closing(doc), context())).toBe('done');
    expect(store.statusOf(pending.id)).toBe('pending');
    expect(server.hocuspocus.getDocumentsCount()).toBe(1);

    const other = store.addDoc({ projectionMd: 'Never open', visible: false });
    expect(await handler.execute(closing(other), context())).toBe('done');
    expect(server.hocuspocus.getDocumentsCount()).toBe(1);
  });
});
