import { DOC_MAX_BYTES, type ChatDocEdit } from '@physalis/contracts';
import { activity, chatDocEdits, chatMessages, docOperations, items } from '@physalis/db';
import { brainDocEditKit, createCoreFixture, domainErrorOf, insertChatMessage, openTestDb, type BrainDocEditKit, type CoreFixture, type TestDb } from '@physalis/testing';
import { and, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { openCore, type OpenedCore } from '../../../create-core.ts';
import type { CollabStore } from '../../docs/domain/collab.ts';
import { openCollabStore } from '../../docs/persistence/collab-store.ts';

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
  fx = await createCoreFixture(testDb.db, 'Workspace of the Brain edit card');
});

const key = () => randomUUID();
const CLOUD = { providerKind: 'cloud', provider: 'openai', model: 'cloud-model' } as const;

const cardsOf = (messageId: string) => testDb.db.select().from(chatDocEdits).where(and(eq(chatDocEdits.workspaceId, fx.workspaceId), eq(chatDocEdits.messageId, messageId)));
const docEditsIn = async (conversationId: string, messageId: string): Promise<readonly ChatDocEdit[] | undefined> =>
  (await core.getConversation(fx.ctx, conversationId, {})).messages.find((message) => message.id === messageId)?.docEdits;

async function startedTurn(text: string) {
  const conversationId = (await core.createConversation(fx.ctx, {}, key())).response.id;
  const turn = await core.startChatTurn(fx.ctx, conversationId, { kind: 'send', messageId: randomUUID(), text, context: [], ...CLOUD });
  if (turn.kind !== 'started') throw new Error('the turn should start');
  return { conversationId, messageId: turn.assistantMessageId };
}

describe('[core:brain-revert-card] the card of the Brain doc edit', () => {
  it('[core:brain-revert-card] the edit writes the operation, the job, the activity and the card in the same transaction', async () => {
    const doc = await kit.newDoc('A.\n\nP.\n\nB.', 'Q4 plan');
    const answer = await kit.streamingAnswer();
    const { operationId, card } = await kit.edit(answer, 3, { ref: doc.ref, edits: [{ oldText: '\n\nP.', newText: '' }] });
    expect(card).toEqual({ editId: card.editId, docId: doc.id, ref: doc.ref, title: 'Q4 plan', docState: 'active', edit: { status: 'pending' }, undo: null });
    const [row] = await cardsOf(answer.messageId);
    const [written] = await testDb.db
      .select({ id: activity.id })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, doc.id), eq(activity.operation, 'edit_doc')));
    expect(row).toMatchObject({ id: card.editId, seq: 3, docItemId: doc.id, title: 'Q4 plan', operationId, activityId: written?.id, requestedByActorId: fx.actorId, state: 'applied', undoOperationId: null });
    const jobs = await testDb.db.execute(sql`select count(*)::int as total from pgboss.job where name = 'doc-ops' and data->>'operationId' = ${operationId}`);
    expect(jobs.rows[0]).toEqual({ total: 1 });
  });

  it('[core:brain-revert-card] an unchanged edit writes no card', async () => {
    const doc = await kit.newDoc('A.\n\nB.');
    const answer = await kit.streamingAnswer();
    const result = await core.applyChatDocEdit(fx.ctx, { ...answer, seq: 1 }, { ref: doc.ref, contentMd: 'A.\n\nB.\n' }, { hideLocalOnly: true });
    expect(result.kind).toBe('unchanged');
    expect(await cardsOf(answer.messageId)).toEqual([]);
  });

  it('[core:brain-revert-card] the refusals text_not_found and too_big write no card', async () => {
    const doc = await kit.newDoc('A.\n\nB.');
    const answer = await kit.streamingAnswer();
    const missing = await core.applyChatDocEdit(fx.ctx, { ...answer, seq: 1 }, { ref: doc.ref, edits: [{ oldText: 'Does not exist.', newText: 'X.' }] }, { hideLocalOnly: true });
    expect(missing.kind).toBe('text_not_found');
    const nearMax = await kit.newDoc(`y${'a'.repeat(DOC_MAX_BYTES - 2)}`);
    const big = await core.applyChatDocEdit(fx.ctx, { ...answer, seq: 2 }, { ref: nearMax.ref, edits: [{ oldText: 'y', newText: 'bbbb' }] }, { hideLocalOnly: true });
    expect(big.kind).toBe('too_big');
    expect(await cardsOf(answer.messageId)).toEqual([]);
  });

  it('[core:brain-revert-card] the same key returns the same card without a second row', async () => {
    const doc = await kit.newDoc('A.\n\nB.');
    const answer = await kit.streamingAnswer();
    const input = { ref: doc.ref, edits: [{ oldText: 'A.', newText: 'A2.' }] };
    const first = await kit.edit(answer, 1, input);
    const again = await kit.edit(answer, 1, input);
    expect(again).toEqual(first);
    expect(await cardsOf(answer.messageId)).toHaveLength(1);
  });

  it('[core:brain-revert-card] the reread conversation shows the card pending, then applied once the collab wrote the operation', async () => {
    const doc = await kit.newDoc('A.\n\nB.');
    const answer = await kit.streamingAnswer();
    const { operationId, card } = await kit.edit(answer, 1, { ref: doc.ref, edits: [{ oldText: 'A.', newText: 'A2.' }] });
    expect(await docEditsIn(answer.conversationId, answer.messageId)).toEqual([card]);
    await kit.applies(doc, operationId, 'A2.\n\nB.');
    expect(await docEditsIn(answer.conversationId, answer.messageId)).toEqual([{ ...card, edit: { status: 'applied' } }]);
  });

  it('[core:brain-revert-card] the reread conversation shows the card failed with the code the collab wrote', async () => {
    const doc = await kit.newDoc('A.\n\nB.');
    const answer = await kit.streamingAnswer();
    const { operationId, card } = await kit.edit(answer, 1, { ref: doc.ref, edits: [{ oldText: 'A.', newText: 'A2.' }] });
    await kit.fails(doc, operationId, 'text_not_found');
    expect(await docEditsIn(answer.conversationId, answer.messageId)).toEqual([{ ...card, edit: { status: 'failed', code: 'text_not_found' } }]);
  });

  it('[core:brain-revert-card] a doc_edit part without a row comes as gone, the title as the ref, the edit applied and no undo', async () => {
    const answer = await kit.streamingAnswer();
    const part: ChatDocEdit = { editId: randomUUID(), docId: randomUUID(), ref: 'DOC-77', title: 'Some', docState: 'active', edit: { status: 'pending' }, undo: null };
    const answered = await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: answer.conversationId, role: 'assistant', parts: [{ type: 'text', text: 'Done.' }, { type: 'doc_edit', ...part }] });
    expect(await docEditsIn(answer.conversationId, answered.id)).toEqual([{ ...part, title: 'DOC-77', docState: 'gone', edit: { status: 'applied' }, undo: null }]);
  });

  it('[core:brain-revert-card] a row without the part (the answer failed after the queued edit) still shows in the reread conversation', async () => {
    const doc = await kit.newDoc('A.\n\nB.');
    const answer = await kit.streamingAnswer();
    const { card } = await kit.edit(answer, 1, { ref: doc.ref, edits: [{ oldText: 'B.', newText: 'B2.' }] });
    await core.finishChatTurn(fx.ctx, answer.conversationId, answer.messageId, { status: 'failed', parts: [{ type: 'text', text: '' }], usageId: null, traceId: null, errorCode: 'internal' });
    expect(await docEditsIn(answer.conversationId, answer.messageId)).toEqual([card]);
  });

  it('[core:brain-revert-card] the operation of the card is of its doc and of kind edit', async () => {
    const doc = await kit.newDoc('A.\n\nB.');
    const answer = await kit.streamingAnswer();
    const { card } = await kit.edit(answer, 1, { ref: doc.ref, edits: [{ oldText: 'A.', newText: 'A2.' }] });
    const [row] = await testDb.db
      .select({ docItemId: docOperations.docItemId, kind: docOperations.kind, cardDoc: chatDocEdits.docItemId })
      .from(chatDocEdits)
      .innerJoin(docOperations, and(eq(docOperations.workspaceId, chatDocEdits.workspaceId), eq(docOperations.id, chatDocEdits.operationId)))
      .where(eq(chatDocEdits.id, card.editId));
    expect(row).toEqual({ docItemId: doc.id, kind: 'edit', cardDoc: doc.id });
  });

  it('[core:brain-revert-card] the model\'s history carries the note of each state, the undone one included, and the export the line', async () => {
    const pendingDoc = await kit.newDoc('Pending.\n\nEnd.', 'Pending');
    const appliedDoc = await kit.newDoc('Applied.\n\nEnd.', 'Applied');
    const failedDoc = await kit.newDoc('Failed.\n\nEnd.', 'Failed');
    const undoneDoc = await kit.newDoc('Undone.\n\nEnd.', 'Undone');
    const answer = await startedTurn('edit the docs');
    await kit.edit(answer, 1, { ref: pendingDoc.ref, edits: [{ oldText: 'Pending.', newText: 'P2.' }] });
    const applied = await kit.edit(answer, 2, { ref: appliedDoc.ref, edits: [{ oldText: 'Applied.', newText: 'A2.' }] });
    await kit.applies(appliedDoc, applied.operationId, 'A2.\n\nEnd.');
    const failed = await kit.edit(answer, 3, { ref: failedDoc.ref, edits: [{ oldText: 'Failed.', newText: 'F2.' }] });
    await kit.fails(failedDoc, failed.operationId, 'ambiguous_match');
    const undone = await kit.edit(answer, 4, { ref: undoneDoc.ref, edits: [{ oldText: 'Undone.', newText: 'D2.' }] });
    await kit.applies(undoneDoc, undone.operationId, 'D2.\n\nEnd.');
    await core.undoChatDocEdit(fx.ctx, answer.conversationId, answer.messageId, undone.card.editId, key());
    await core.finishChatTurn(fx.ctx, answer.conversationId, answer.messageId, { status: 'done', parts: [{ type: 'text', text: 'I edited it.' }], usageId: null, traceId: null, errorCode: null });

    const next = await core.startChatTurn(fx.ctx, answer.conversationId, { kind: 'send', messageId: randomUUID(), text: 'and now?', context: [], ...CLOUD });
    if (next.kind !== 'started') throw new Error('the turn should start');
    expect(next.history.at(-1)?.text).toBe(
      [
        'I edited it.',
        [
          `[Brain edit on ${pendingDoc.ref}: applying to the doc.]`,
          `[Brain edit on ${appliedDoc.ref}: applied to the doc.]`,
          `[Brain edit on ${failedDoc.ref}: not applied to the doc (ambiguous_match).]`,
          `[Brain edit on ${undoneDoc.ref}: undone by the person.]`,
        ].join('\n'),
      ].join('\n\n'),
    );
    await core.finishChatTurn(fx.ctx, answer.conversationId, next.assistantMessageId, { status: 'done', parts: [{ type: 'text', text: 'Ok.' }], usageId: null, traceId: null, errorCode: null });
    const exported = await core.exportChatConversation(fx.ctx, answer.conversationId, { format: 'md' });
    expect(exported.markdown).toContain(`_Brain edit: ${appliedDoc.ref} — Applied._`);
    expect(exported.markdown).toContain(`_Brain edit: ${failedDoc.ref} — Failed (not applied to doc)._`);
    expect(exported.markdown).toContain(`_Brain edit: ${undoneDoc.ref} — Undone (undone)._`);
  });

  it('[core:brain-revert-card] the purge of the doc with an applied card and an undone one: no foreign key error, both go, the parts are gone with the ref as the title', async () => {
    const doc = await kit.newDoc('A.\n\nB.\n\nC.', 'Will vanish');
    const answer = await kit.streamingAnswer();
    const first = await kit.edit(answer, 1, { ref: doc.ref, edits: [{ oldText: 'A.', newText: 'A2.' }] });
    await kit.applies(doc, first.operationId, 'A2.\n\nB.\n\nC.');
    const second = await kit.edit(answer, 2, { ref: doc.ref, edits: [{ oldText: 'C.', newText: 'C2.' }] });
    await kit.applies(doc, second.operationId, 'A2.\n\nB.\n\nC2.');
    const undone = await core.undoChatDocEdit(fx.ctx, answer.conversationId, answer.messageId, second.card.editId, key());
    expect(undone.response.edit.undo).toMatchObject({ status: 'pending' });
    await core.finishChatTurn(fx.ctx, answer.conversationId, answer.messageId, {
      status: 'done',
      parts: [{ type: 'text', text: 'Done.' }, { type: 'doc_edit', ...first.card }, { type: 'doc_edit', ...second.card }],
      usageId: null,
      traceId: null,
      errorCode: null,
    });
    await core.deleteDoc(fx.ctx, doc.id, key());
    await core.purgeTrashedDoc(fx.ctx, doc.id, key());

    expect(await cardsOf(answer.messageId)).toEqual([]);
    expect(await testDb.db.select({ id: items.id }).from(items).where(eq(items.id, doc.id))).toEqual([]);
    expect(await docEditsIn(answer.conversationId, answer.messageId)).toEqual([
      { ...first.card, title: doc.ref, docState: 'gone', edit: { status: 'applied' }, undo: null },
      { ...second.card, title: doc.ref, docState: 'gone', edit: { status: 'applied' }, undo: null },
    ]);
    const [stored] = await testDb.db.select({ parts: chatMessages.parts }).from(chatMessages).where(eq(chatMessages.id, answer.messageId));
    expect(JSON.stringify(stored?.parts)).not.toContain('Will vanish');
  });

  it('[core:brain-revert-card] the deleted conversation keeps the card, and its undo is not_found conversation', async () => {
    const doc = await kit.newDoc('A.\n\nB.');
    const answer = await kit.streamingAnswer();
    const { operationId, card } = await kit.edit(answer, 1, { ref: doc.ref, edits: [{ oldText: 'A.', newText: 'A2.' }] });
    await kit.applies(doc, operationId, 'A2.\n\nB.');
    await core.finishChatTurn(fx.ctx, answer.conversationId, answer.messageId, { status: 'done', parts: [{ type: 'text', text: 'Done.' }], usageId: null, traceId: null, errorCode: null });
    await core.deleteConversation(fx.ctx, answer.conversationId, key());
    expect(await cardsOf(answer.messageId)).toHaveLength(1);
    expect(await domainErrorOf(core.undoChatDocEdit(fx.ctx, answer.conversationId, answer.messageId, card.editId, key()))).toMatchObject({ kind: 'not_found', resource: 'conversation' });
  });
});
