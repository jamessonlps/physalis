import { chatConversations, docOperations, items } from '@physalis/db';
import {
  brainDocEditKit,
  createCoreFixture,
  holdLock,
  openTestDb,
  waitFor,
  waitingSessions,
  type BrainAnswer,
  type BrainDocEditKit,
  type CoreFixture,
  type KitDoc,
  type QueuedBrainEdit,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq, sql, type SQL } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { openCore, type OpenedCore } from '../../../create-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import type { CollabStore } from '../../docs/domain/collab.ts';
import { openCollabStore } from '../../docs/persistence/collab-store.ts';

let testDb: TestDb;
let opened: OpenedCore;
let core: ApiCore;
let store: CollabStore;
let fx: CoreFixture;
let kit: BrainDocEditKit;

beforeAll(async () => {
  testDb = await openTestDb({ max: 12 });
  opened = openCore(testDb.connectionString, { max: 10 });
  core = opened.core;
  store = openCollabStore(testDb.connectionString, { max: 4 });
  kit = brainDocEditKit({ db: testDb.db, core, store, fx: () => fx });
});

afterAll(async () => {
  await store.close();
  await opened.close();
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the edit undo races');
});

const key = () => randomUUID();

interface Edited extends QueuedBrainEdit {
  readonly doc: KitDoc;
  readonly answer: BrainAnswer;
}

async function editedDoc(): Promise<Edited> {
  const doc = await kit.newDoc('A.\n\nX.\n\nB.');
  const answer = await kit.streamingAnswer();
  const edit = await kit.edit(answer, 1, { ref: doc.ref, edits: [{ oldText: 'A.', newText: 'A2.' }] });
  await kit.applies(doc, edit.operationId, 'A2.\n\nX.\n\nB.');
  return { ...edit, doc, answer };
}

const undo = (edited: Edited, idempotencyKey = key()) =>
  core.undoChatDocEdit(fx.ctx, edited.answer.conversationId, edited.answer.messageId, edited.card.editId, idempotencyKey);

async function outcomeOf<Response>(promise: Promise<Response>): Promise<{ response: Response } | { error: unknown }> {
  try {
    return { response: await promise };
  } catch (error) {
    if (error instanceof DomainFailure) return { error: error.error };
    throw error;
  }
}

const rowLocks = async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple'));

async function inOrder<First, Second>(lock: SQL, first: () => Promise<First>, second: () => Promise<Second>): Promise<[First, Second]> {
  const held = await holdLock(testDb.db, (tx) => tx.execute(lock));
  const firstRun = first();
  await waitFor(async () => (await rowLocks()) >= 1, { timeoutMs: 10_000, description: 'the first write to wait for the lock' });
  const secondRun = second();
  await waitFor(async () => (await rowLocks()) >= 2, { timeoutMs: 10_000, description: 'the second write to wait for the lock' });
  await held.release();
  return Promise.all([firstRun, secondRun]);
}

const conversationLock = (edited: Edited) => sql`select 1 from ${chatConversations} where ${chatConversations.itemId} = ${edited.answer.conversationId} for update`;
const docLock = (doc: KitDoc) => sql`select 1 from ${items} where ${items.id} = ${doc.id} for update`;
const operationsOf = (doc: KitDoc) =>
  testDb.db.select({ id: docOperations.id, kind: docOperations.kind, actorId: docOperations.actorId }).from(docOperations).where(and(eq(docOperations.docItemId, doc.id))).orderBy(asc(docOperations.createdAt), asc(docOperations.id));

describe('[core:brain-revert-concurrency] the races of the undo of a Brain doc edit', () => {
  it('[core:brain-revert-concurrency] a double click on Undo with two keys: the first undoes, the second is edit_already_undone', async () => {
    const edited = await editedDoc();
    const [first, second] = await inOrder(conversationLock(edited), () => outcomeOf(undo(edited)), () => outcomeOf(undo(edited)));
    expect(first).toMatchObject({ response: { response: { edit: { undo: { status: 'pending', restored: 1, kept: 0 } } } } });
    expect(second).toEqual({ error: { kind: 'validation', issues: [{ path: ['editId'], code: 'edit_already_undone' }] } });
    expect((await operationsOf(edited.doc)).filter((operation) => operation.kind === 'undo')).toHaveLength(1);
  });

  it('[core:brain-revert-concurrency] a double click with the same key: the same answer, one undo operation', async () => {
    const edited = await editedDoc();
    const same = key();
    const [first, second] = await inOrder(conversationLock(edited), () => undo(edited, same), () => undo(edited, same));
    expect(second.response).toEqual(first.response);
    expect([first.replayed, second.replayed].sort()).toEqual([false, true]);
    expect((await operationsOf(edited.doc)).filter((operation) => operation.kind === 'undo')).toHaveLength(1);
  });

  it('[core:brain-revert-concurrency] the undo against the person archiving the doc, in both orders', async () => {
    const undoFirst = await editedDoc();
    const [undone, archived] = await inOrder(docLock(undoFirst.doc), () => outcomeOf(undo(undoFirst)), () => outcomeOf(core.archiveDoc(fx.ctx, undoFirst.doc.id, key())));
    expect(undone).toMatchObject({ response: { response: { edit: { undo: { status: 'pending' } } } } });
    expect(archived).toMatchObject({ response: {} });

    const archiveFirst = await editedDoc();
    const [archivedFirst, refused] = await inOrder(docLock(archiveFirst.doc), () => outcomeOf(core.archiveDoc(fx.ctx, archiveFirst.doc.id, key())), () => outcomeOf(undo(archiveFirst)));
    expect(archivedFirst).toMatchObject({ response: {} });
    expect(refused).toEqual({ error: { kind: 'not_found', resource: 'doc' } });
    expect((await operationsOf(archiveFirst.doc)).filter((operation) => operation.kind === 'undo')).toEqual([]);
  });

  it('[core:brain-revert-concurrency] the undo against the next Brain edit of the same doc, in both orders: both go to the queue in the order of the lock', async () => {
    const undoFirst = await editedDoc();
    const nextAnswer = await kit.streamingAnswer();
    const [undone, edited] = await inOrder(
      docLock(undoFirst.doc),
      () => undo(undoFirst),
      () => kit.edit(nextAnswer, 1, { ref: undoFirst.doc.ref, edits: [{ oldText: 'B.', newText: 'B2.' }] }),
    );
    expect(undone.response.edit.undo?.status).toBe('pending');
    expect((await operationsOf(undoFirst.doc)).slice(-2).map((operation) => operation.id)).toEqual([expect.any(String), edited.operationId]);
    expect((await operationsOf(undoFirst.doc)).slice(-2).map((operation) => operation.kind)).toEqual(['undo', 'edit']);

    const editFirst = await editedDoc();
    const otherAnswer = await kit.streamingAnswer();
    const [editedFirst, undoneAfter] = await inOrder(
      docLock(editFirst.doc),
      () => kit.edit(otherAnswer, 1, { ref: editFirst.doc.ref, edits: [{ oldText: 'B.', newText: 'B2.' }] }),
      () => undo(editFirst),
    );
    expect(undoneAfter.response.edit.undo).toEqual({ status: 'pending', restored: 1, kept: 0 });
    expect((await operationsOf(editFirst.doc)).slice(-2).map((operation) => [operation.id === editedFirst.operationId, operation.kind])).toEqual([
      [true, 'edit'],
      [false, 'undo'],
    ]);
  });
});
