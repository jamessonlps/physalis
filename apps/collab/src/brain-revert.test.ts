import { ActorId, DOC_MAX_BYTES, JOB_PAYLOAD_VERSION } from '@physalis/contracts';
import type { CollabDocKey, CollabPendingOperation, JobContext } from '@physalis/core';
import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { FakeCollabStore } from '../test-kit/fake-store.ts';
import { harness, memoryLog } from '../test-kit/harness.ts';
import { createDocOpsHandler } from './operations.ts';
import { projectDocument, stateFromMarkdown } from './projections.ts';
import type { CollabServer } from './server.ts';

const servers = harness();

afterEach(async () => {
  await servers.stopAll();
});

function storedMarkdown(store: FakeCollabStore, key: CollabDocKey): string {
  const state = store.doc(key).state;
  const doc = new Y.Doc();
  try {
    if (state !== null) Y.applyUpdate(doc, state);
    return projectDocument(doc).markdown;
  } finally {
    doc.destroy();
  }
}

function context(): JobContext {
  return { jobId: 'job-1', queue: 'doc-ops', attempt: 1, lastAttempt: false, signal: new AbortController().signal, log: memoryLog() };
}

function payload(doc: CollabDocKey, operation: CollabPendingOperation) {
  return { version: JOB_PAYLOAD_VERSION, workspaceId: doc.workspaceId, docItemId: doc.docItemId, operationId: operation.id };
}

async function brainEdits(server: CollabServer, store: FakeCollabStore, key: CollabDocKey, edits: readonly { oldText: string; newText: string }[]): Promise<CollabPendingOperation> {
  const operation = store.addEditOperation(key, { mode: 'replace_text', edits: edits.map((edit) => ({ ...edit, replaceAll: false })) });
  expect(await server.applyOperation(key, operation)).toEqual({ kind: 'applied' });
  return operation;
}

async function personEdits(server: CollabServer, store: FakeCollabStore, key: CollabDocKey, contentMd: string): Promise<void> {
  expect(await server.applyOperation(key, store.addEditOperation(key, { mode: 'replace_doc', contentMd }))).toEqual({ kind: 'applied' });
}

describe('[collab:brain-revert-operation] the undo of one Brain doc edit', () => {
  it('[collab:brain-revert-operation] the paragraph the Brain deleted comes back', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nP.\n\nB.') });
    const edit = await brainEdits(server, store, doc, [{ oldText: 'P.\n\n', newText: '' }]);
    expect(storedMarkdown(store, doc)).toBe('A.\n\nB.\n');
    expect(await server.applyOperation(doc, store.addOperationUndo(doc, edit.id))).toEqual({ kind: 'applied' });
    expect(storedMarkdown(store, doc)).toBe('A.\n\nP.\n\nB.\n');
  });

  it('[collab:brain-revert-operation] the passage the Brain replaced goes back to the text from before', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nOld.\n\nC.') });
    const edit = await brainEdits(server, store, doc, [{ oldText: 'Old.', newText: 'New.' }]);
    expect(await server.applyOperation(doc, store.addOperationUndo(doc, edit.id))).toEqual({ kind: 'applied' });
    expect(storedMarkdown(store, doc)).toBe('A.\n\nOld.\n\nC.\n');
  });

  it('[collab:brain-revert-operation] it reads the versions of that operation, never those of a session', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nOld.') });
    const edit = await brainEdits(server, store, doc, [{ oldText: 'Old.', newText: 'New.' }]);
    expect(await server.applyOperation(doc, store.addOperationUndo(doc, edit.id))).toEqual({ kind: 'applied' });
    expect(store.count('readOperationTextVersions')).toBe(1);
    expect(store.count('readSessionTextVersions')).toBe(0);
  });

  it('[collab:brain-revert-operation] only that edit goes back: another Brain edit of the doc stays', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nX.\n\nB.') });
    const first = await brainEdits(server, store, doc, [{ oldText: 'A.', newText: 'A1.' }]);
    await brainEdits(server, store, doc, [{ oldText: 'B.', newText: 'B1.' }]);
    expect(await server.applyOperation(doc, store.addOperationUndo(doc, first.id))).toEqual({ kind: 'applied' });
    expect(storedMarkdown(store, doc)).toBe('A.\n\nX.\n\nB1.\n');
  });

  it('[collab:brain-revert-operation] a passage the person changed after the edit stays, without an error, and the other goes back', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nC.\n\nX.\n\nD.\n\nB.') });
    const edit = await brainEdits(server, store, doc, [
      { oldText: 'C.', newText: 'C2.' },
      { oldText: 'D.', newText: 'D2.' },
    ]);
    await personEdits(server, store, doc, 'A.\n\nC2.\n\nX.\n\nD2 of the person.\n\nB.');
    expect(await server.applyOperation(doc, store.addOperationUndo(doc, edit.id))).toEqual({ kind: 'applied' });
    expect(storedMarkdown(store, doc)).toBe('A.\n\nC.\n\nX.\n\nD2 of the person.\n\nB.\n');
  });

  it('[collab:brain-revert-operation] nothing to bring back on the live doc: applied without a write nor a version', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nOld.') });
    const edit = await brainEdits(server, store, doc, [{ oldText: 'Old.', newText: 'New.' }]);
    await personEdits(server, store, doc, 'A.\n\nNew, changed.');
    const versions = store.versionsOf(doc).length;
    const stores = store.count('store');
    const undo = store.addOperationUndo(doc, edit.id);
    expect(await server.applyOperation(doc, undo)).toEqual({ kind: 'applied' });
    expect(storedMarkdown(store, doc)).toBe('A.\n\nNew, changed.\n');
    expect(store.statusOf(undo.id)).toBe('applied');
    expect(store.versionsOf(doc)).toHaveLength(versions);
    expect(store.count('store')).toBe(stores + 1);
  });

  it('[collab:brain-revert-operation] a revert above the size limit fails with too_big, without touching the doc', async () => {
    const { store, server } = await servers.start();
    const half = Math.ceil(DOC_MAX_BYTES * 0.6);
    const doc = store.addDoc({ state: stateFromMarkdown(`A.\n\n${'x'.repeat(half)}\n\nZ.`) });
    const edit = store.addEditOperation(doc, { mode: 'replace_doc', contentMd: 'A.\n\nShort.\n\nZ.' });
    expect(await server.applyOperation(doc, edit)).toEqual({ kind: 'applied' });
    await personEdits(server, store, doc, `${'y'.repeat(half)}\n\nA.\n\nShort.\n\nZ.`);
    expect(await server.applyOperation(doc, store.addOperationUndo(doc, edit.id))).toEqual({ kind: 'failed', code: 'too_big' });
    expect(storedMarkdown(store, doc).endsWith('A.\n\nShort.\n\nZ.\n')).toBe(true);
  });

  it('[collab:brain-revert-operation] the version before the edit gone fails with apply_failed, without touching the doc', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nOld.') });
    const edit = await brainEdits(server, store, doc, [{ oldText: 'Old.', newText: 'New.' }]);
    const [baseline] = store.versionsOf(doc);
    if (baseline === undefined) throw new Error('missing baseline');
    const readVersion = store.readVersion.bind(store);
    store.readVersion = (input) => (input.versionId === baseline.id ? Promise.resolve(null) : readVersion(input));
    expect(await server.applyOperation(doc, store.addOperationUndo(doc, edit.id))).toEqual({ kind: 'failed', code: 'apply_failed' });
    expect(storedMarkdown(store, doc)).toBe('A.\n\nNew.\n');
  });

  it('[collab:brain-revert-operation] a passage that stays never calls readVersion', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nOld.') });
    const edit = await brainEdits(server, store, doc, [{ oldText: 'Old.', newText: 'New.' }]);
    await personEdits(server, store, doc, 'A.\n\nNew, of the person.');
    const reads = store.count('readVersion');
    expect(await server.applyOperation(doc, store.addOperationUndo(doc, edit.id))).toEqual({ kind: 'applied' });
    expect(store.count('readVersion')).toBe(reads);
  });

  it('[collab:brain-revert-operation] the version of the undo goes by the undo way, with the person as the author', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nOld.') });
    const edit = await brainEdits(server, store, doc, [{ oldText: 'Old.', newText: 'New.' }]);
    const person = ActorId.parse(crypto.randomUUID());
    const undo = store.addOperationUndo(doc, edit.id, person);
    expect(await server.applyOperation(doc, undo)).toEqual({ kind: 'applied' });
    expect(store.statusOf(undo.id)).toBe('applied');
    expect(store.versionsOf(doc).at(-1)).toMatchObject({ via: 'undo', operationId: undo.id, authors: [person] });
  });

  it('[collab:brain-revert-operation] by the doc-ops handler: the undo of an archived doc fails with doc_not_found, with no version', async () => {
    const { store, server, log } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nOld.') });
    const edit = await brainEdits(server, store, doc, [{ oldText: 'Old.', newText: 'New.' }]);
    store.doc(doc).visible = false;
    const versions = store.versionsOf(doc).length;
    const undo = store.addOperationUndo(doc, edit.id);
    expect(await createDocOpsHandler({ store, server, log }).execute(payload(doc, undo), context())).toBe('done');
    expect(store.statusOf(undo.id)).toBe('doc_not_found');
    expect(store.versionsOf(doc)).toHaveLength(versions);
  });

  it('[collab:brain-revert-operation] by the doc-ops handler: the undo of a doc sent to the "Trash" fails with doc_not_found, with no version', async () => {
    const { store, server, log } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nP.\n\nB.') });
    const edit = await brainEdits(server, store, doc, [{ oldText: 'P.\n\n', newText: '' }]);
    const undo = store.addOperationUndo(doc, edit.id);
    store.doc(doc).visible = false;
    const versions = store.versionsOf(doc).length;
    expect(await createDocOpsHandler({ store, server, log }).execute(payload(doc, undo), context())).toBe('done');
    expect(store.statusOf(undo.id)).toBe('doc_not_found');
    expect(store.versionsOf(doc)).toHaveLength(versions);
    expect(storedMarkdown(store, doc)).toBe('A.\n\nB.\n');
  });
});
