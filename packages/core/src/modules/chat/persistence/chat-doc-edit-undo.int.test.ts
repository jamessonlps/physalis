import { AgentSessionId, type ChatDocEditInput, type ExecutionContextInput } from '@physalis/contracts';
import { activity, chatDocEdits, docOperations } from '@physalis/db';
import {
  brainDocEditKit,
  createCoreFixture,
  createUserActor,
  domainErrorOf,
  grantAgentSession,
  insertDocOperationRow,
  openTestDb,
  type BrainAnswer,
  type BrainDocEditKit,
  type CoreFixture,
  type KitDoc,
  type QueuedBrainEdit,
  type TestDb,
} from '@physalis/testing';
import { and, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { openCore, type OpenedCore } from '../../../create-core.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';
import type { CollabStore } from '../../docs/domain/collab.ts';
import { openCollabStore } from '../../docs/persistence/collab-store.ts';
import { readPendingDocState } from '../../docs/persistence/docs-pending.ts';

let testDb: TestDb;
let opened: OpenedCore;
let core: ApiCore;
let store: CollabStore;
let fx: CoreFixture;
let kit: BrainDocEditKit;

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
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
  fx = await createCoreFixture(testDb.db, 'Workspace of the undo of the Brain edit');
});

const key = () => randomUUID();

interface Edited extends QueuedBrainEdit {
  readonly doc: KitDoc;
  readonly answer: BrainAnswer;
}

async function editedDoc(contentMd: string, input: Omit<ChatDocEditInput, 'ref'>, after: string): Promise<Edited> {
  const doc = await kit.newDoc(contentMd);
  const answer = await kit.streamingAnswer();
  const edit = await kit.edit(answer, 1, { ref: doc.ref, ...input });
  await kit.applies(doc, edit.operationId, after);
  return { ...edit, doc, answer };
}

const undo = (edited: Edited, idempotencyKey = key(), context: ExecutionContextInput = fx.ctx) =>
  core.undoChatDocEdit(context, edited.answer.conversationId, edited.answer.messageId, edited.card.editId, idempotencyKey);

async function written(edited: Edited) {
  const undos = await testDb.db.select({ id: docOperations.id }).from(docOperations).where(and(eq(docOperations.docItemId, edited.doc.id), eq(docOperations.kind, 'undo')));
  const compensations = await testDb.db.select({ id: activity.id }).from(activity).where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'undo_chat_doc_edit')));
  const [card] = await testDb.db.select({ state: chatDocEdits.state, undoOperationId: chatDocEdits.undoOperationId }).from(chatDocEdits).where(eq(chatDocEdits.id, edited.card.editId));
  return { undos: undos.length, compensations: compensations.length, card };
}

const NOTHING = { undos: 0, compensations: 0, card: { state: 'applied', undoOperationId: null } };
const refusal = (code: string) => ({ kind: 'validation', issues: [{ path: ['editId'], code }] });
const effective = async (doc: KitDoc) => (await inTransaction(testDb.db, (tx) => readPendingDocState(tx, doc.workspaceId, doc.id))).effectiveMd;

describe('[core:brain-revert-undo] the person undoes a Brain doc edit', () => {
  it('[core:brain-revert-undo] the undo writes the undo operation, the job, the compensation and the card undone, with no quota and the same revision', async () => {
    const edited = await editedDoc('A.\n\nP.\n\nB.', { edits: [{ oldText: '\n\nP.', newText: '' }] }, 'A.\n\nB.');
    const revision = (await core.getDoc(fx.ctx, edited.doc.ref)).revision;
    const { response, replayed } = await undo(edited);
    expect(replayed).toBe(false);
    expect(response).toEqual({ edit: { ...edited.card, edit: { status: 'applied' }, undo: { status: 'pending', restored: 1, kept: 0 } } });
    const [card] = await testDb.db.select().from(chatDocEdits).where(eq(chatDocEdits.id, edited.card.editId));
    expect(card).toMatchObject({ state: 'undone', undoneByActorId: fx.actorId, restoredCount: 1, keptCount: 0 });
    const [operation] = await testDb.db.select().from(docOperations).where(eq(docOperations.id, card?.undoOperationId ?? ''));
    expect(operation).toMatchObject({ kind: 'undo', actorId: fx.actorId, sessionId: null, contentMd: '', payload: { operationId: edited.operationId }, key: `undo-op:${edited.operationId}`, appliedAt: null });
    const jobs = await testDb.db.execute(sql`select count(*)::int as total from pgboss.job where name = 'doc-ops' and data->>'operationId' = ${operation?.id ?? ''}`);
    expect(jobs.rows[0]).toEqual({ total: 1 });
    const [compensation] = await testDb.db.select().from(activity).where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'undo_chat_doc_edit')));
    const [edit] = await testDb.db.select({ id: activity.id }).from(activity).where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'edit_doc')));
    expect(compensation).toMatchObject({
      actorId: fx.actorId,
      itemId: edited.doc.id,
      before: { operationId: edited.operationId },
      after: { operationId: operation?.id },
      revision: null,
      sessionId: null,
      compensatedActivityId: edit?.id,
    });
    expect(JSON.stringify(compensation)).not.toContain('P.');
    expect((await core.getDoc(fx.ctx, edited.doc.ref)).revision).toBe(revision);
  });

  it('[core:brain-revert-undo] the edit still in the queue is refused with edit_not_applied, writing nothing', async () => {
    const doc = await kit.newDoc('A.\n\nB.');
    const answer = await kit.streamingAnswer();
    const edit = await kit.edit(answer, 1, { ref: doc.ref, edits: [{ oldText: 'A.', newText: 'A2.' }] });
    const edited = { ...edit, doc, answer };
    expect(await domainErrorOf(undo(edited))).toEqual(refusal('edit_not_applied'));
    expect(await written(edited)).toEqual(NOTHING);
  });

  it('[core:brain-revert-undo] the edit that failed in the collab is refused with edit_not_applied, writing nothing', async () => {
    const doc = await kit.newDoc('A.\n\nB.');
    const answer = await kit.streamingAnswer();
    const edit = await kit.edit(answer, 1, { ref: doc.ref, edits: [{ oldText: 'A.', newText: 'A2.' }] });
    await kit.fails(doc, edit.operationId, 'text_not_found');
    const edited = { ...edit, doc, answer };
    expect(await domainErrorOf(undo(edited))).toEqual(refusal('edit_not_applied'));
    expect(await written(edited)).toEqual(NOTHING);
  });

  it('[core:brain-revert-undo] the edit applied without a version is refused with edit_not_applied, writing nothing', async () => {
    const doc = await kit.newDoc('A.\n\nB.');
    const answer = await kit.streamingAnswer();
    const edit = await kit.edit(answer, 1, { ref: doc.ref, edits: [{ oldText: 'A.', newText: 'A2.' }] });
    await testDb.db.update(docOperations).set({ appliedAt: sql`now()` }).where(eq(docOperations.id, edit.operationId));
    const edited = { ...edit, doc, answer };
    expect(await domainErrorOf(undo(edited))).toEqual(refusal('edit_not_applied'));
    expect(await written(edited)).toEqual(NOTHING);
  });

  it('[core:brain-revert-undo] the edit whose two versions have no difference of blocks is refused with edit_not_applied, writing nothing', async () => {
    const edited = await editedDoc('A.\n\nB.', { edits: [{ oldText: 'A.', newText: 'A2.' }] }, 'A.\n\nB.');
    expect(await domainErrorOf(undo(edited))).toEqual(refusal('edit_not_applied'));
    expect(await written(edited)).toEqual(NOTHING);
  });

  it('[core:brain-revert-undo] the doc archived is not_found doc, writing nothing', async () => {
    const edited = await editedDoc('A.\n\nB.', { edits: [{ oldText: 'A.', newText: 'A2.' }] }, 'A2.\n\nB.');
    await core.archiveDoc(fx.ctx, edited.doc.id, key());
    expect(await domainErrorOf(undo(edited))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await written(edited)).toEqual(NOTHING);
  });

  it('[core:brain-revert-undo] the doc in the "Trash" is not_found doc, writing nothing', async () => {
    const edited = await editedDoc('A.\n\nB.', { edits: [{ oldText: 'A.', newText: 'A2.' }] }, 'A2.\n\nB.');
    await core.deleteDoc(fx.ctx, edited.doc.id, key());
    expect(await domainErrorOf(undo(edited))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await written(edited)).toEqual(NOTHING);
  });

  it('[core:brain-revert-undo] the same key returns the same answer, replayed, without a second operation', async () => {
    const edited = await editedDoc('A.\n\nB.', { edits: [{ oldText: 'A.', newText: 'A2.' }] }, 'A2.\n\nB.');
    const same = key();
    const first = await undo(edited, same);
    const again = await undo(edited, same);
    expect(again).toEqual({ response: first.response, replayed: true });
    expect((await written(edited)).undos).toBe(1);
  });

  it('[core:brain-revert-undo] another key after the undo is refused with edit_already_undone, writing nothing more', async () => {
    const edited = await editedDoc('A.\n\nB.', { edits: [{ oldText: 'A.', newText: 'A2.' }] }, 'A2.\n\nB.');
    await undo(edited);
    const before = await written(edited);
    expect(await domainErrorOf(undo(edited))).toEqual(refusal('edit_already_undone'));
    expect(await written(edited)).toEqual(before);
  });

  it('[core:brain-revert-undo] an undo that failed in the collab is final: another key is refused with edit_already_undone', async () => {
    const edited = await editedDoc('A.\n\nB.', { edits: [{ oldText: 'A.', newText: 'A2.' }] }, 'A2.\n\nB.');
    await undo(edited);
    const before = await written(edited);
    await kit.fails(edited.doc, before.card?.undoOperationId ?? '', 'doc_not_found');
    const [read] = (await core.getConversation(fx.ctx, edited.answer.conversationId, {})).messages.flatMap((message) => message.docEdits ?? []);
    expect(read?.undo).toEqual({ status: 'failed', code: 'doc_not_found', restored: 1, kept: 0 });
    expect(await domainErrorOf(undo(edited))).toEqual(refusal('edit_already_undone'));
    expect(await written(edited)).toEqual(before);
  });

  it('[core:brain-revert-undo] every passage changed after the edit is refused with edit_changed_after, writing nothing', async () => {
    const edited = await editedDoc('A.\n\nOld.', { edits: [{ oldText: 'Old.', newText: 'New.' }] }, 'A.\n\nNew.');
    await kit.personTypes(edited.doc, 'A.\n\nNew, of the person.');
    expect(await domainErrorOf(undo(edited))).toEqual(refusal('edit_changed_after'));
    expect(await written(edited)).toEqual(NOTHING);
  });

  it('[core:brain-revert-undo] one passage goes back and another one changed after: the numbers 1 and 1', async () => {
    const edited = await editedDoc(
      'A.\n\nC.\n\nX.\n\nD.\n\nB.',
      {
        edits: [
          { oldText: 'C.', newText: 'C2.' },
          { oldText: 'D.', newText: 'D2.' },
        ],
      },
      'A.\n\nC2.\n\nX.\n\nD2.\n\nB.',
    );
    await kit.personTypes(edited.doc, 'A.\n\nC2.\n\nX.\n\nD2 of the person.\n\nB.');
    const { response } = await undo(edited);
    expect(response.edit.undo).toEqual({ status: 'pending', restored: 1, kept: 1 });
    expect(await effective(edited.doc)).toBe('A.\n\nC.\n\nX.\n\nD2 of the person.\n\nB.');
  });

  it('[core:brain-revert-undo] two Brain edits of the same doc: undoing the first reverts only it, the second stays', async () => {
    const doc = await kit.newDoc('A.\n\nX.\n\nB.');
    const answer = await kit.streamingAnswer();
    const first = await kit.edit(answer, 1, { ref: doc.ref, edits: [{ oldText: 'A.', newText: 'A2.' }] });
    await kit.applies(doc, first.operationId, 'A2.\n\nX.\n\nB.');
    const second = await kit.edit(answer, 2, { ref: doc.ref, edits: [{ oldText: 'B.', newText: 'B2.' }] });
    await kit.applies(doc, second.operationId, 'A2.\n\nX.\n\nB2.');
    const { response } = await undo({ ...first, doc, answer });
    expect(response.edit.undo).toEqual({ status: 'pending', restored: 1, kept: 0 });
    expect(await effective(doc)).toBe('A.\n\nX.\n\nB2.');
  });

  it('[core:brain-revert-undo] the second Brain edit overlaps the first: undoing the first is refused with edit_changed_after, writing nothing', async () => {
    const doc = await kit.newDoc('A.\n\nOld.');
    const answer = await kit.streamingAnswer();
    const first = await kit.edit(answer, 1, { ref: doc.ref, edits: [{ oldText: 'Old.', newText: 'New.' }] });
    await kit.applies(doc, first.operationId, 'A.\n\nNew.');
    const second = await kit.edit(answer, 2, { ref: doc.ref, edits: [{ oldText: 'New.', newText: 'Brand new.' }] });
    await kit.applies(doc, second.operationId, 'A.\n\nBrand new.');
    const edited = { ...first, doc, answer };
    expect(await domainErrorOf(undo(edited))).toEqual(refusal('edit_changed_after'));
    expect(await written(edited)).toEqual(NOTHING);
  });

  it('[core:brain-revert-undo] a whole rewrite (contentMd) goes back whole', async () => {
    const edited = await editedDoc('A.\n\nB.\n\nC.', { contentMd: 'All new.' }, 'All new.');
    const { response } = await undo(edited);
    expect(response.edit.undo?.status).toBe('pending');
    expect(await effective(edited.doc)).toBe('A.\n\nB.\n\nC.');
  });

  it('[core:brain-revert-undo] an edit with several passages goes back whole', async () => {
    const edited = await editedDoc(
      'A.\n\nX.\n\nB.\n\nY.\n\nC.',
      {
        edits: [
          { oldText: 'A.', newText: 'A2.' },
          { oldText: 'B.', newText: 'B2.' },
          { oldText: '\n\nC.', newText: '' },
        ],
      },
      'A2.\n\nX.\n\nB2.\n\nY.',
    );
    const { response } = await undo(edited);
    expect(response.edit.undo).toEqual({ status: 'pending', restored: 3, kept: 0 });
    expect(await effective(edited.doc)).toBe('A.\n\nX.\n\nB.\n\nY.\n\nC.');
  });

  it('[core:brain-revert-undo] a Brain edit followed by an MCP agent edit of the same doc: only the Brain one goes back', async () => {
    const edited = await editedDoc('A.\n\nX.\n\nB.', { edits: [{ oldText: 'A.', newText: 'A2.' }] }, 'A2.\n\nX.\n\nB.');
    const sessionId = AgentSessionId.parse((await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId })).sessionId);
    const agentRow = await insertDocOperationRow(testDb.db, {
      workspaceId: edited.doc.workspaceId,
      docItemId: edited.doc.docItemId,
      actorId: fx.agentActorId,
      sessionId,
      kind: 'edit',
      contentMd: '',
      payload: { mode: 'replace_text', edits: [{ oldText: 'B.', newText: 'B from the agent.', replaceAll: false }] },
    });
    await kit.applies(edited.doc, agentRow.id, 'A2.\n\nX.\n\nB from the agent.');
    const { response } = await undo(edited);
    expect(response.edit.undo).toEqual({ status: 'pending', restored: 1, kept: 0 });
    expect(await effective(edited.doc)).toBe('A.\n\nX.\n\nB from the agent.');
  });

  it('[core:brain-revert-undo] with the "Edit docs" switch off, the person still undoes', async () => {
    const edited = await editedDoc('A.\n\nB.', { edits: [{ oldText: 'A.', newText: 'A2.' }] }, 'A2.\n\nB.');
    await core.setBrainAbility(fx.ctx, { group: 'edit_docs', enabled: false }, key());
    expect((await undo(edited)).response.edit.undo?.status).toBe('pending');
  });

  it('[core:brain-revert-undo] another person of the workspace is not_found conversation, writing nothing', async () => {
    const edited = await editedDoc('A.\n\nB.', { edits: [{ oldText: 'A.', newText: 'A2.' }] }, 'A2.\n\nB.');
    const { actor } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId });
    expect(await domainErrorOf(undo(edited, key(), { workspaceId: fx.workspaceId, actorId: actor.id }))).toEqual({ kind: 'not_found', resource: 'conversation' });
    expect(await written(edited)).toEqual(NOTHING);
  });

  it('[core:brain-revert-undo] the agent is forbidden, writing nothing', async () => {
    const edited = await editedDoc('A.\n\nB.', { edits: [{ oldText: 'A.', newText: 'A2.' }] }, 'A2.\n\nB.');
    expect(await domainErrorOf(undo(edited, key(), { ...fx.ctx, actorId: fx.agentActorId }))).toEqual({ kind: 'forbidden' });
    expect(await written(edited)).toEqual(NOTHING);
  });

  it('[core:brain-revert-undo] the deleted conversation is not_found conversation, writing nothing', async () => {
    const edited = await editedDoc('A.\n\nB.', { edits: [{ oldText: 'A.', newText: 'A2.' }] }, 'A2.\n\nB.');
    await core.deleteConversation(fx.ctx, edited.answer.conversationId, key());
    expect(await domainErrorOf(undo(edited))).toEqual({ kind: 'not_found', resource: 'conversation' });
    expect(await written(edited)).toEqual(NOTHING);
  });

  it('[core:brain-revert-undo] the card of another conversation is not_found chat_message, writing nothing', async () => {
    const edited = await editedDoc('A.\n\nB.', { edits: [{ oldText: 'A.', newText: 'A2.' }] }, 'A2.\n\nB.');
    const other = await kit.streamingAnswer();
    expect(await domainErrorOf(core.undoChatDocEdit(fx.ctx, other.conversationId, other.messageId, edited.card.editId, key()))).toEqual({ kind: 'not_found', resource: 'chat_message' });
    expect(await domainErrorOf(core.undoChatDocEdit(fx.ctx, edited.answer.conversationId, other.messageId, edited.card.editId, key()))).toEqual({ kind: 'not_found', resource: 'chat_message' });
    expect(await written(edited)).toEqual(NOTHING);
  });
});
