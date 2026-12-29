import { ActorId, AgentSessionId, collabDocumentName, DOC_EDITOR_SCHEMA_VERSION, DOC_MAX_BYTES, JOB_PAYLOAD_VERSION, type DocVersionId } from '@physalis/contracts';
import type { CollabDocKey, CollabPendingOperation, JobContext } from '@physalis/core';
import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { FakeCollabStore } from '../test-kit/fake-store.ts';
import { harness, memoryLog } from '../test-kit/harness.ts';
import { editBlocks, replaceValue } from './doc-diff.ts';
import { createDocOpsHandler } from './operations.ts';
import { appendValue, projectDocument, readValue, stateFromMarkdown } from './projections.ts';
import type { CollabServer } from './server.ts';

const servers = harness();

afterEach(async () => {
  await servers.stopAll();
});

const newSession = () => AgentSessionId.parse(crypto.randomUUID());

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

function storedBlockIds(store: FakeCollabStore, key: CollabDocKey): unknown[] {
  const state = store.doc(key).state;
  const doc = new Y.Doc();
  try {
    if (state !== null) Y.applyUpdate(doc, state);
    return readValue(doc).map((block) => block['id']);
  } finally {
    doc.destroy();
  }
}

function liveDoc(server: CollabServer, key: CollabDocKey): Y.Doc {
  const loaded = server.hocuspocus.documents.get(collabDocumentName(key.workspaceId, key.docItemId));
  if (loaded === undefined) throw new Error('doc not loaded');
  return loaded;
}

function context(): JobContext {
  return { jobId: 'job-1', queue: 'doc-ops', attempt: 1, lastAttempt: false, signal: new AbortController().signal, log: memoryLog() };
}

function payload(doc: CollabDocKey, operation: CollabPendingOperation) {
  return { version: JOB_PAYLOAD_VERSION, workspaceId: doc.workspaceId, docItemId: doc.docItemId, operationId: operation.id };
}

function mention(ref: string) {
  return { type: 'mention', value: ref, children: [{ text: '' }] };
}

function stateOf(value: Parameters<typeof appendValue>[1]): Uint8Array {
  const ydoc = new Y.Doc();
  try {
    appendValue(ydoc, value);
    return Y.encodeStateAsUpdate(ydoc);
  } finally {
    ydoc.destroy();
  }
}

function storedBlocks(store: FakeCollabStore, key: CollabDocKey) {
  const state = store.doc(key).state;
  const doc = new Y.Doc();
  try {
    if (state !== null) Y.applyUpdate(doc, state);
    return readValue(doc);
  } finally {
    doc.destroy();
  }
}

async function personEdits(server: CollabServer, store: FakeCollabStore, key: CollabDocKey, contentMd: string): Promise<void> {
  expect(await server.applyOperation(key, store.addEditOperation(key, { mode: 'replace_doc', contentMd }))).toEqual({ kind: 'applied' });
}

describe('[collab:text-revert-operation] the undo of the text of a session', () => {
  it('[collab:text-revert-operation] an append of the session goes away, in a version of the undo written by the person', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nB.') });
    const session = newSession();
    await server.applyOperation(doc, store.addOperation(doc, 'From the session.', undefined, session));
    expect(storedMarkdown(store, doc)).toBe('A.\n\nB.\n\nFrom the session.\n');
    const person = ActorId.parse(crypto.randomUUID());
    const undo = store.addUndoOperation(doc, session, person);
    expect(await server.applyOperation(doc, undo)).toEqual({ kind: 'applied' });
    expect(storedMarkdown(store, doc)).toBe('A.\n\nB.\n');
    expect(store.statusOf(undo.id)).toBe('applied');
    expect(store.versionsOf(doc).at(-1)).toMatchObject({ via: 'undo', operationId: undo.id, authors: [person] });
  });

  it('[collab:text-revert-operation] an edit of the session (a replaced text) goes back to the text from before', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nOld.\n\nC.') });
    const session = newSession();
    await server.applyOperation(doc, store.addEditOperation(doc, { mode: 'replace_text', edits: [{ oldText: 'Old.', newText: 'New.', replaceAll: false }] }, undefined, session));
    expect(storedMarkdown(store, doc)).toBe('A.\n\nNew.\n\nC.\n');
    expect(await server.applyOperation(doc, store.addUndoOperation(doc, session))).toEqual({ kind: 'applied' });
    expect(storedMarkdown(store, doc)).toBe('A.\n\nOld.\n\nC.\n');
  });

  it('[collab:text-revert-operation] an append and an edit of the session both go back in one write', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nB.') });
    const session = newSession();
    await server.applyOperation(doc, store.addOperation(doc, 'E.', undefined, session));
    await server.applyOperation(doc, store.addEditOperation(doc, { mode: 'replace_text', edits: [{ oldText: 'A.', newText: 'A2.', replaceAll: false }] }, undefined, session));
    const stores = store.count('store');
    expect(await server.applyOperation(doc, store.addUndoOperation(doc, session))).toEqual({ kind: 'applied' });
    expect(storedMarkdown(store, doc)).toBe('A.\n\nB.\n');
    expect(store.count('store')).toBe(stores + 1);
  });

  it('[collab:text-revert-operation] an edit someone made between two operations of the session stays', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nX.\n\nC.\n\nY.\n\nD.') });
    const session = newSession();
    await server.applyOperation(doc, store.addEditOperation(doc, { mode: 'replace_text', edits: [{ oldText: 'A.', newText: 'A1.', replaceAll: false }] }, undefined, session));
    await personEdits(server, store, doc, 'A1.\n\nX.\n\nFrom the person.\n\nY.\n\nD.');
    await server.applyOperation(doc, store.addEditOperation(doc, { mode: 'replace_text', edits: [{ oldText: 'D.', newText: 'D1.', replaceAll: false }] }, undefined, session));
    expect(await server.applyOperation(doc, store.addUndoOperation(doc, session))).toEqual({ kind: 'applied' });
    expect(storedMarkdown(store, doc)).toBe('A.\n\nX.\n\nFrom the person.\n\nY.\n\nD.\n');
  });

  it('[collab:text-revert-operation] a passage someone changed after the session stays and the others go back', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nX.\n\nB.\n\nY.\n\nC.') });
    const session = newSession();
    await server.applyOperation(
      doc,
      store.addEditOperation(
        doc,
        {
          mode: 'replace_text',
          edits: [
            { oldText: 'A.', newText: 'A1.', replaceAll: false },
            { oldText: 'C.', newText: 'C1.', replaceAll: false },
          ],
        },
        undefined,
        session,
      ),
    );
    await personEdits(server, store, doc, 'A1.\n\nX.\n\nB.\n\nY.\n\nC1 of the person.');
    expect(await server.applyOperation(doc, store.addUndoOperation(doc, session))).toEqual({ kind: 'applied' });
    expect(storedMarkdown(store, doc)).toBe('A.\n\nX.\n\nB.\n\nY.\n\nC1 of the person.\n');
  });

  it('[collab:text-revert-operation] nothing to bring back: the undo is applied without a write nor a version', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.') });
    const session = newSession();
    await server.applyOperation(doc, store.addOperation(doc, 'From the session.', undefined, session));
    await personEdits(server, store, doc, 'A.\n\nFrom the session, changed.');
    const versions = store.versionsOf(doc).length;
    const undo = store.addUndoOperation(doc, session);
    expect(await server.applyOperation(doc, undo)).toEqual({ kind: 'applied' });
    expect(storedMarkdown(store, doc)).toBe('A.\n\nFrom the session, changed.\n');
    expect(store.statusOf(undo.id)).toBe('applied');
    expect(store.versionsOf(doc)).toHaveLength(versions);
  });

  it('[collab:text-revert-operation] only the operations of the undone session go back; another session keeps its text', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.') });
    const session = newSession();
    const other = newSession();
    await server.applyOperation(doc, store.addOperation(doc, 'From another.', undefined, other));
    await server.applyOperation(doc, store.addOperation(doc, 'From the session.', undefined, session));
    expect(await server.applyOperation(doc, store.addUndoOperation(doc, session))).toEqual({ kind: 'applied' });
    expect(storedMarkdown(store, doc)).toBe('A.\n\nFrom another.\n');
  });

  it('[collab:text-revert-operation] an operation of the session queued after the undo is not reverted by it', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.') });
    const session = newSession();
    await server.applyOperation(doc, store.addOperation(doc, 'Before.', undefined, session));
    const undo = store.addUndoOperation(doc, session);
    const later = store.addOperation(doc, 'Afterwards.', undefined, session);
    expect(await server.applyOperation(doc, undo)).toEqual({ kind: 'applied' });
    expect(storedMarkdown(store, doc)).toBe('A.\n');
    expect(await server.applyOperation(doc, later)).toEqual({ kind: 'applied' });
    expect(storedMarkdown(store, doc)).toBe('A.\n\nAfterwards.\n');
  });

  it('[collab:text-revert-operation] a failed operation of the session (no version) is skipped; the others go back', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.') });
    const session = newSession();
    const failed = store.addEditOperation(doc, { mode: 'replace_text', edits: [{ oldText: 'Does not exist.', newText: 'X.', replaceAll: false }] }, undefined, session);
    expect(await server.applyOperation(doc, failed)).toMatchObject({ kind: 'failed' });
    await server.applyOperation(doc, store.addOperation(doc, 'B.', undefined, session));
    expect(await server.applyOperation(doc, store.addUndoOperation(doc, session))).toEqual({ kind: 'applied' });
    expect(storedMarkdown(store, doc)).toBe('A.\n');
  });

  it('[collab:text-revert-operation] the blocks the undo does not touch keep their id', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nB.\n\nC.') });
    const session = newSession();
    await server.applyOperation(doc, store.addEditOperation(doc, { mode: 'replace_text', edits: [{ oldText: 'B.', newText: 'B2.', replaceAll: false }] }, undefined, session));
    const before = storedBlockIds(store, doc);
    expect(await server.applyOperation(doc, store.addUndoOperation(doc, session))).toEqual({ kind: 'applied' });
    expect(storedMarkdown(store, doc)).toBe('A.\n\nB.\n\nC.\n');
    const after = storedBlockIds(store, doc);
    expect([after[0], after[2]]).toEqual([before[0], before[2]]);
  });

  it('[collab:text-revert-operation] the version before an operation gone or from a newer schema fails with apply_failed, without touching the doc', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.') });
    const session = newSession();
    await server.applyOperation(doc, store.addOperation(doc, 'B.', undefined, session));
    const [baseline] = store.versionsOf(doc);
    if (baseline === undefined) throw new Error('missing baseline');
    const index = store.versions.indexOf(baseline);
    store.versions[index] = { ...baseline, schemaVersion: DOC_EDITOR_SCHEMA_VERSION + 1 };
    expect(await server.applyOperation(doc, store.addUndoOperation(doc, session))).toEqual({ kind: 'failed', code: 'apply_failed' });
    expect(storedMarkdown(store, doc)).toBe('A.\n\nB.\n');
    const readVersion = store.readVersion.bind(store);
    store.readVersion = (input) => (input.versionId === baseline.id ? Promise.resolve(null) : readVersion(input));
    store.versions[index] = baseline;
    expect(await server.applyOperation(doc, store.addUndoOperation(doc, session))).toEqual({ kind: 'failed', code: 'apply_failed' });
    expect(storedMarkdown(store, doc)).toBe('A.\n\nB.\n');
  });

  it('[collab:text-revert-operation] a version whose blocks no longer match its digest fails with apply_failed, without touching the doc', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nOld.\n\nC.') });
    const session = newSession();
    await server.applyOperation(doc, store.addEditOperation(doc, { mode: 'replace_text', edits: [{ oldText: 'Old.', newText: 'New.', replaceAll: false }] }, undefined, session));
    const [baseline] = store.versionsOf(doc);
    if (baseline === undefined) throw new Error('missing baseline');
    baseline.content = { ...baseline.content, blocks: [{ type: 'p', id: 'other', children: [{ text: 'Other.' }] }] };
    expect(await server.applyOperation(doc, store.addUndoOperation(doc, session))).toEqual({ kind: 'failed', code: 'apply_failed' });
    expect(storedMarkdown(store, doc)).toBe('A.\n\nNew.\n\nC.\n');
  });

  it('[collab:text-revert-operation] a revert above the size limit fails with too_big, without touching the doc', async () => {
    const { store, server } = await servers.start();
    const half = Math.ceil(DOC_MAX_BYTES * 0.6);
    const doc = store.addDoc({ state: stateFromMarkdown(`A.\n\n${'x'.repeat(half)}\n\nZ.`) });
    const session = newSession();
    await server.applyOperation(doc, store.addEditOperation(doc, { mode: 'replace_doc', contentMd: 'A.\n\nShort.\n\nZ.' }, undefined, session));
    await personEdits(server, store, doc, `${'y'.repeat(half)}\n\nA.\n\nShort.\n\nZ.`);
    expect(await server.applyOperation(doc, store.addUndoOperation(doc, session))).toEqual({ kind: 'failed', code: 'too_big' });
    expect(storedMarkdown(store, doc).endsWith('A.\n\nShort.\n\nZ.\n')).toBe(true);
  });

  it('[collab:text-revert-operation] a database failure on the read of the session versions is retried, then applies', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.') });
    const session = newSession();
    await server.applyOperation(doc, store.addOperation(doc, 'B.', undefined, session));
    const undo = store.addUndoOperation(doc, session);
    store.failNext('readSessionTextVersions');
    await expect(server.applyOperation(doc, undo)).rejects.toThrow();
    expect(storedMarkdown(store, doc)).toBe('A.\n\nB.\n');
    expect(await server.applyOperation(doc, undo)).toEqual({ kind: 'applied' });
    expect(storedMarkdown(store, doc)).toBe('A.\n');
  });

  it('[collab:text-revert-operation] the doc changes between the read and the write so that an unread version is needed: apply_failed', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nX.\n\nC.') });
    const session = newSession();
    await server.applyOperation(doc, store.addEditOperation(doc, { mode: 'replace_text', edits: [{ oldText: 'A.', newText: 'A1.', replaceAll: false }] }, undefined, session));
    await personEdits(server, store, doc, 'P.\n\nX.\n\nC.');
    await server.applyOperation(doc, store.addEditOperation(doc, { mode: 'replace_text', edits: [{ oldText: 'C.', newText: 'C1.', replaceAll: false }] }, undefined, session));
    const readVersion = store.readVersion.bind(store);
    store.readVersion = async (input: CollabDocKey & { readonly versionId: DocVersionId }) => {
      const read = await readVersion(input);
      replaceValue(liveDoc(server, doc), editBlocks('A1.\n\nX.\n\nC1.'));
      return read;
    };
    expect(await server.applyOperation(doc, store.addUndoOperation(doc, session))).toEqual({ kind: 'failed', code: 'apply_failed' });
  });

  it('[collab:text-revert-operation] the passages come back with the ids and the mentions of the version, not rebuilt from the Markdown', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({
      state: stateOf([
        { type: 'p', id: 'block-a', children: [{ text: 'A.' }] },
        { type: 'p', id: 'block-mention', children: [{ text: 'See ' }, mention('TASK-7'), { text: ' here.' }] },
      ]),
    });
    const session = newSession();
    await server.applyOperation(doc, store.addEditOperation(doc, { mode: 'replace_doc', contentMd: 'A.' }, undefined, session));
    expect(storedMarkdown(store, doc)).toBe('A.\n');
    expect(await server.applyOperation(doc, store.addUndoOperation(doc, session))).toEqual({ kind: 'applied' });
    const [, back] = storedBlocks(store, doc);
    expect(back?.['id']).toBe('block-mention');
    expect(back?.children).toEqual([{ text: 'See ' }, mention('TASK-7'), { text: ' here.' }]);
  });

  it('[collab:text-revert-operation] the blocks of "before" are read on demand: an operation whose passages all stay never calls readVersion', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.') });
    const kept = newSession();
    await server.applyOperation(doc, store.addOperation(doc, 'From the session.', undefined, kept));
    await personEdits(server, store, doc, 'A.\n\nFrom the session, changed.');
    const reads = store.count('readVersion');
    expect(await server.applyOperation(doc, store.addUndoOperation(doc, kept))).toEqual({ kind: 'applied' });
    expect(store.count('readVersion')).toBe(reads);
    const back = newSession();
    await server.applyOperation(doc, store.addOperation(doc, 'Back.', undefined, back));
    expect(await server.applyOperation(doc, store.addUndoOperation(doc, back))).toEqual({ kind: 'applied' });
    expect(store.count('readVersion')).toBe(reads + 1);
    expect(storedMarkdown(store, doc)).toBe('A.\n\nFrom the session, changed.\n');
  });

  it('[collab:text-revert-operation] a version "before" written in an older schema goes up on a copy and enters with block ids', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nOld.\n\nC.') });
    const session = newSession();
    await server.applyOperation(doc, store.addEditOperation(doc, { mode: 'replace_text', edits: [{ oldText: 'Old.', newText: 'New.', replaceAll: false }] }, undefined, session));
    const [baseline] = store.versionsOf(doc);
    if (baseline === undefined) throw new Error('missing baseline');
    const withoutIds = baseline.content.blocks.map((block) => (typeof block === 'object' && block !== null ? Object.fromEntries(Object.entries(block).filter(([name]) => name !== 'id')) : block));
    const old = { ...baseline, schemaVersion: 1, content: { ...baseline.content, blocks: withoutIds } };
    store.versions[store.versions.indexOf(baseline)] = old;
    expect(await server.applyOperation(doc, store.addUndoOperation(doc, session))).toEqual({ kind: 'applied' });
    expect(storedMarkdown(store, doc)).toBe('A.\n\nOld.\n\nC.\n');
    const ids = storedBlocks(store, doc).map((block) => block['id']);
    expect(ids.every((id) => typeof id === 'string' && id !== '')).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect(old.content.blocks.some((block) => typeof block === 'object' && block !== null && 'id' in block)).toBe(false);
  });

  it('[collab:text-revert-operation] by the doc-ops handler: the undo of an archived doc and of a doc in the "Trash" fails with doc_not_found, with no version', async () => {
    const { store, server, log } = await servers.start();
    const handler = createDocOpsHandler({ store, server, log });
    for (const state of ['archived', 'in Trash']) {
      const doc = store.addDoc({ state: stateFromMarkdown('A.') });
      const session = newSession();
      await server.applyOperation(doc, store.addOperation(doc, 'B.', undefined, session));
      store.doc(doc).visible = false;
      const versions = store.versionsOf(doc).length;
      const undo = store.addUndoOperation(doc, session);
      expect(await handler.execute(payload(doc, undo), context()), state).toBe('done');
      expect(store.statusOf(undo.id), state).toBe('doc_not_found');
      expect(store.versionsOf(doc), state).toHaveLength(versions);
      expect(storedMarkdown(store, doc), state).toBe('A.\n\nB.\n');
    }
  });

  it('[collab:text-revert-operation] by the doc-ops handler: an undo out of shape fails with apply_failed and the next operation runs', async () => {
    const { store, server, log } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.') });
    const broken = store.addUnsupportedOperation(doc);
    const next = store.addOperation(doc, 'Afterwards.');
    expect(await createDocOpsHandler({ store, server, log }).execute(payload(doc, next), context())).toBe('done');
    expect(store.statusOf(broken.id)).toBe('apply_failed');
    expect(store.statusOf(next.id)).toBe('applied');
    expect(storedMarkdown(store, doc)).toBe('A.\n\nAfterwards.\n');
  });

  it('[collab:text-revert-operation] by the doc-ops handler: an edit of the session still pending is applied first, and the undo reverts it from its version', async () => {
    const { store, server, log } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nOld.') });
    const session = newSession();
    const edit = store.addEditOperation(doc, { mode: 'replace_text', edits: [{ oldText: 'Old.', newText: 'New.', replaceAll: false }] }, undefined, session);
    const undo = store.addUndoOperation(doc, session);
    expect(await createDocOpsHandler({ store, server, log }).execute(payload(doc, undo), context())).toBe('done');
    expect([store.statusOf(edit.id), store.statusOf(undo.id)]).toEqual(['applied', 'applied']);
    expect(storedMarkdown(store, doc)).toBe('A.\n\nOld.\n');
    expect(store.versionsOf(doc).map((version) => [version.via, version.operationId])).toEqual([
      ['baseline', null],
      ['mcp', edit.id],
      ['undo', undo.id],
    ]);
  });
});
