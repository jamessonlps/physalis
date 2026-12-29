import { randomUUID } from 'node:crypto';
import { collabDocumentName, JOB_PAYLOAD_VERSION, WorkspaceId, type ChatDocEdit, type ChatDocEditInput } from '@physalis/contracts';
import { DOC_OPS, openCollabStore, openCore, openQueueRuntime, type CollabDocKey, type OpenedCore } from '@physalis/core';
import { createChatConversation, createCoreFixture, grantAgentSession, insertChatMessage, openPersonSession, openTestDb, waitFor, type CoreFixture, type TestDb } from '@physalis/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { memoryLog } from '../test-kit/harness.ts';
import { ORIGIN, openTab, type Tab } from '../test-kit/tabs.ts';
import { editBlocks, replaceValue } from './doc-diff.ts';
import { createDocOpsHandler } from './operations.ts';
import { appendValue, projectDocument } from './projections.ts';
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
  fx = await createCoreFixture(testDb.db, 'Workspace of the undo of the Brain edit in collab');
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Doc = CollabDocKey & { readonly ref: string };

interface Answer {
  readonly conversationId: string;
  readonly messageId: string;
}

interface BrainEdit {
  readonly answer: Answer;
  readonly operationId: string;
  readonly card: ChatDocEdit;
}

async function newDoc(contentMd: string): Promise<Doc> {
  const { response } = await opened.core.createDoc(fx.ctx, { title: 'Doc', location: { kind: 'space', id: fx.spaceId }, contentMd }, `doc-${randomUUID()}`);
  return { workspaceId: WorkspaceId.parse(fx.workspaceId), docItemId: response.id, ref: response.ref };
}

async function startCollab(options: { readonly queue: boolean } = { queue: false }) {
  const log = memoryLog();
  const store = openCollabStore(testDb.connectionString);
  const server = createCollabServer({ store, allowedOrigins: [ORIGIN], debounceMs: 50, idleUnloadMs: 600_000, health: () => Promise.resolve(true), log });
  const handler = createDocOpsHandler({ store, server, log });
  const runtime = options.queue ? openQueueRuntime(testDb.connectionString, { queues: [DOC_OPS], handlers: [handler], pollingIntervalSeconds: 0.5, log }) : null;
  await runtime?.start();
  const port = await server.listen(0, '127.0.0.1');
  cleanups.push(async () => {
    await runtime?.stop({ timeoutMs: 2000 });
    await server.close(2000);
    await store.close();
  });
  const run = (doc: CollabDocKey, operationId: string) =>
    handler.execute(
      { version: JOB_PAYLOAD_VERSION, workspaceId: doc.workspaceId, docItemId: doc.docItemId, operationId },
      { jobId: randomUUID(), queue: 'doc-ops', attempt: 1, lastAttempt: false, signal: new AbortController().signal, log },
    );
  return { port, server, run };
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

async function streamingAnswer(): Promise<Answer> {
  const { item } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, title: 'Edit doc' });
  await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, authorActorId: fx.actorId, parts: [{ type: 'text', text: 'edit the doc' }] });
  const answer = await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, role: 'assistant', status: 'streaming', parts: [] });
  return { conversationId: item.id, messageId: answer.id };
}

async function brainEdits(doc: Doc, input: Omit<ChatDocEditInput, 'ref'>): Promise<BrainEdit> {
  const answer = await streamingAnswer();
  const result = await opened.core.applyChatDocEdit(fx.ctx, { ...answer, seq: 1 }, { ref: doc.ref, ...input }, { hideLocalOnly: true });
  if (result.kind !== 'queued') throw new Error(`the Brain edit did not go to the queue: ${result.kind}`);
  return { answer, operationId: result.operationId, card: result.edit };
}

async function undoes(edit: BrainEdit) {
  const { response } = await opened.core.undoChatDocEdit(fx.ctx, edit.answer.conversationId, edit.answer.messageId, edit.card.editId, randomUUID());
  const { rows } = await testDb.pool.query<{ id: string }>(`SELECT undo_operation_id AS id FROM chat_doc_edits WHERE id = $1`, [edit.card.editId]);
  return { card: response.edit, undoId: rows[0]?.id ?? '' };
}

async function cardOf(edit: BrainEdit): Promise<ChatDocEdit | undefined> {
  const { messages } = await opened.core.getConversation(fx.ctx, edit.answer.conversationId, {});
  return messages.flatMap((message) => message.docEdits ?? []).find((card) => card.editId === edit.card.editId);
}

async function personTypes(tab: Tab, server: ReturnType<typeof createCollabServer>, doc: CollabDocKey, markdown: string): Promise<void> {
  replaceValue(tab.document, editBlocks(markdown));
  await waitFor(
    () => {
      const loaded = server.hocuspocus.documents.get(collabDocumentName(doc.workspaceId, doc.docItemId));
      return loaded !== undefined && projectDocument(loaded).markdown === `${markdown}\n`;
    },
    { timeoutMs: 10_000, description: "the server to have the person's text" },
  );
}

async function storedText(doc: Doc): Promise<string> {
  const { current } = await opened.core.listDocVersions(fx.ctx, doc.ref, {});
  return (await opened.core.readDocVersion(fx.ctx, doc.ref, current ?? '', {})).contentMd.trim();
}

async function versionCount(doc: Doc): Promise<number> {
  const { rows } = await testDb.pool.query<{ total: string }>(`SELECT count(*) AS total FROM doc_versions WHERE doc_item_id = $1`, [doc.docItemId]);
  return Number(rows[0]?.total ?? 0);
}

async function statusOf(operationId: string): Promise<{ applied: boolean; errorCode: string | null }> {
  const { rows } = await testDb.pool.query<{ applied: boolean; error_code: string | null }>(`SELECT applied_at IS NOT NULL AS applied, error_code FROM doc_operations WHERE id = $1`, [operationId]);
  return { applied: rows[0]?.applied ?? false, errorCode: rows[0]?.error_code ?? null };
}

const paragraph = (text: string) => [{ type: 'p', children: [{ text }] }];

describe('[collab:brain-revert-acceptance] the undo of a Brain doc edit through the collab', () => {
  it('[collab:brain-revert-acceptance] the acceptance criterion through the queue: the deleted paragraph comes back in the open tab, in a version of the Brain conversation', async () => {
    const doc = await newDoc('Intro.\n\nParagraph that the Brain deleted.\n\nEnd.');
    const { port } = await startCollab({ queue: true });
    const tab = await openAs(port, doc);
    const edit = await brainEdits(doc, { edits: [{ oldText: '\n\nParagraph that the Brain deleted.', newText: '' }] });
    await waitFor(() => projectDocument(tab.document).markdown === 'Intro.\n\nEnd.\n', { timeoutMs: 30_000, description: 'the tab to receive the edit of the Brain' });
    await waitFor(async () => (await cardOf(edit))?.edit.status === 'applied', { timeoutMs: 30_000, description: 'the card shows the applied edit' });
    const { card, undoId } = await undoes(edit);
    expect(card.undo).toEqual({ status: 'pending', restored: 1, kept: 0 });
    await waitFor(() => projectDocument(tab.document).markdown === 'Intro.\n\nParagraph that the Brain deleted.\n\nEnd.\n', { timeoutMs: 30_000, description: 'the tab to receive the undo' });
    await waitFor(async () => (await statusOf(undoId)).applied, { timeoutMs: 30_000, description: 'the undo to be applied' });
    expect((await cardOf(edit))?.undo).toEqual({ status: 'applied', restored: 1, kept: 0 });
    const { items } = await opened.core.listDocVersions(fx.ctx, doc.ref, {});
    expect(items[0]).toMatchObject({
      via: 'undo',
      current: true,
      origin: { kind: 'brain', conversationId: edit.answer.conversationId, messageId: edit.answer.messageId },
      authors: [{ id: fx.actorId }],
    });
  }, 60_000);

  it('[collab:brain-revert-acceptance] a replaced text goes back to the one from before', async () => {
    const doc = await newDoc('A.\n\nOld.\n\nC.');
    const { run } = await startCollab();
    const edit = await brainEdits(doc, { edits: [{ oldText: 'Old.', newText: 'New.' }] });
    await run(doc, edit.operationId);
    expect(await storedText(doc)).toBe('A.\n\nNew.\n\nC.');
    const { undoId } = await undoes(edit);
    await run(doc, undoId);
    expect(await statusOf(undoId)).toEqual({ applied: true, errorCode: null });
    expect(await storedText(doc)).toBe('A.\n\nOld.\n\nC.');
  }, 60_000);

  it('[collab:brain-revert-acceptance] a whole rewrite goes back whole', async () => {
    const doc = await newDoc('A.\n\nB.\n\nC.');
    const { run } = await startCollab();
    const edit = await brainEdits(doc, { contentMd: 'All new.\n\nSomething else.' });
    await run(doc, edit.operationId);
    const { undoId } = await undoes(edit);
    await run(doc, undoId);
    expect(await storedText(doc)).toBe('A.\n\nB.\n\nC.');
  }, 60_000);

  it('[collab:brain-revert-acceptance] two Brain edits of the same doc: undoing the first takes back only it', async () => {
    const doc = await newDoc('A.\n\nX.\n\nB.');
    const { run } = await startCollab();
    const first = await brainEdits(doc, { edits: [{ oldText: 'A.', newText: 'A of the Brain.' }] });
    await run(doc, first.operationId);
    const second = await brainEdits(doc, { edits: [{ oldText: 'B.', newText: 'B of the Brain.' }] });
    await run(doc, second.operationId);
    const { undoId } = await undoes(first);
    await run(doc, undoId);
    expect(await storedText(doc)).toBe('A.\n\nX.\n\nB of the Brain.');
  }, 60_000);

  it('[collab:brain-revert-acceptance] an MCP agent edit after the Brain edit stays, only the Brain passage goes back', async () => {
    const doc = await newDoc('A.\n\nX.\n\nB.');
    const { run } = await startCollab();
    const edit = await brainEdits(doc, { edits: [{ oldText: 'A.', newText: 'A of the Brain.' }] });
    await run(doc, edit.operationId);
    const agent = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await run(doc, (await opened.core.editDoc(agent.ctx, doc.docItemId, { edits: [{ oldText: 'B.', newText: 'B from the agent.' }] }, randomUUID())).response.operationId);
    const { undoId } = await undoes(edit);
    await run(doc, undoId);
    expect(await storedText(doc)).toBe('A.\n\nX.\n\nB from the agent.');
  }, 60_000);

  it('[collab:brain-revert-acceptance] a passage the person changed in her tab after the edit stays, the other goes back, as the card said', async () => {
    const doc = await newDoc('A.\n\nC.\n\nX.\n\nD.\n\nB.');
    const { port, server, run } = await startCollab();
    const tab = await openAs(port, doc);
    const edit = await brainEdits(doc, {
      edits: [
        { oldText: 'C.', newText: 'C of the Brain.' },
        { oldText: 'D.', newText: 'D of the Brain.' },
      ],
    });
    await run(doc, edit.operationId);
    await waitFor(() => projectDocument(tab.document).markdown.includes('D of the Brain.'), { timeoutMs: 30_000, description: 'the tab to receive the edit' });
    await personTypes(tab, server, doc, 'A.\n\nC of the Brain.\n\nX.\n\nD of the Brain, and of the person.\n\nB.');
    await waitFor(async () => (await storedText(doc)).includes('and of the person'), { timeoutMs: 10_000, description: 'the version of the person to be saved' });
    const { card, undoId } = await undoes(edit);
    expect(card.undo).toEqual({ status: 'pending', restored: 1, kept: 1 });
    await run(doc, undoId);
    await waitFor(() => projectDocument(tab.document).markdown === 'A.\n\nC.\n\nX.\n\nD of the Brain, and of the person.\n\nB.\n', { timeoutMs: 30_000, description: 'the tab to receive the undo' });
  }, 60_000);

  it('[collab:brain-revert-acceptance] the person types at the end while the undo waits: the passage goes back and the typing stays', async () => {
    const doc = await newDoc('A.\n\nMiddle.\n\nZ.');
    const { port, server, run } = await startCollab();
    const tab = await openAs(port, doc);
    const edit = await brainEdits(doc, { edits: [{ oldText: 'Middle.', newText: "Brain's middle." }] });
    await run(doc, edit.operationId);
    await waitFor(() => projectDocument(tab.document).markdown.includes("Brain's middle."), { timeoutMs: 30_000, description: 'the tab to receive the edit' });
    const { undoId } = await undoes(edit);
    appendValue(tab.document, paragraph('Typed afterwards.'));
    await waitFor(
      () => {
        const loaded = server.hocuspocus.documents.get(collabDocumentName(doc.workspaceId, doc.docItemId));
        return loaded !== undefined && projectDocument(loaded).markdown.includes('Typed afterwards.');
      },
      { timeoutMs: 10_000, description: 'the server to have the new text' },
    );
    await run(doc, undoId);
    await waitFor(() => projectDocument(tab.document).markdown === 'A.\n\nMiddle.\n\nZ.\n\nTyped afterwards.\n', { timeoutMs: 30_000, description: 'the tab to receive the undo' });
  }, 60_000);

  it('[collab:brain-revert-acceptance] the person types in the block that goes back while the undo waits: her block stays, the undo is applied', async () => {
    const doc = await newDoc('A.\n\nMiddle.\n\nZ.');
    const { port, server, run } = await startCollab();
    const tab = await openAs(port, doc);
    const edit = await brainEdits(doc, { edits: [{ oldText: 'Middle.', newText: "Brain's middle." }] });
    await run(doc, edit.operationId);
    await waitFor(() => projectDocument(tab.document).markdown.includes("Brain's middle."), { timeoutMs: 30_000, description: 'the tab to receive the edit' });
    const { undoId } = await undoes(edit);
    await personTypes(tab, server, doc, 'A.\n\nMiddle of the Brain, and of the person.\n\nZ.');
    await run(doc, undoId);
    expect(await statusOf(undoId)).toEqual({ applied: true, errorCode: null });
    expect(projectDocument(tab.document).markdown).toBe('A.\n\nMiddle of the Brain, and of the person.\n\nZ.\n');
  }, 60_000);

  it('[collab:brain-revert-acceptance] the same job run twice applies the undo once', async () => {
    const doc = await newDoc('A.\n\nB.');
    const { run } = await startCollab();
    const edit = await brainEdits(doc, { edits: [{ oldText: 'B.', newText: 'B of the Brain.' }] });
    await run(doc, edit.operationId);
    const { undoId } = await undoes(edit);
    await run(doc, undoId);
    const versions = await versionCount(doc);
    await run(doc, undoId);
    expect(await versionCount(doc)).toBe(versions);
    expect(await storedText(doc)).toBe('A.\n\nB.');
  }, 60_000);

  it('[collab:brain-revert-acceptance] the version of the undo compared with the previous one shows what the Brain had written', async () => {
    const doc = await newDoc('A.\n\nB.');
    const { run } = await startCollab();
    const edit = await brainEdits(doc, { contentMd: 'A.\n\nB.\n\nDo Brain.' });
    await run(doc, edit.operationId);
    const { undoId } = await undoes(edit);
    await run(doc, undoId);
    const { current } = await opened.core.listDocVersions(fx.ctx, doc.ref, {});
    const read = await opened.core.readDocVersion(fx.ctx, doc.ref, current ?? '', { compare: 'previous' });
    expect(read.version.via).toBe('undo');
    expect(read.hunks.map((hunk) => [hunk.kind, hunk.before.map((block) => block.markdown), hunk.after.length])).toEqual([['removed', ['Do Brain.'], 0]]);
  }, 60_000);

  it('[collab:brain-revert-acceptance] the doc sent to the "Trash" between the undo and its application: doc_not_found, no version, and the card says the undo failed', async () => {
    const doc = await newDoc('A.\n\nB.');
    const { run } = await startCollab();
    const edit = await brainEdits(doc, { edits: [{ oldText: 'B.', newText: 'B of the Brain.' }] });
    await run(doc, edit.operationId);
    const { undoId } = await undoes(edit);
    await opened.core.deleteDoc(fx.ctx, doc.docItemId, randomUUID());
    const versions = await versionCount(doc);
    await run(doc, undoId);
    expect(await statusOf(undoId)).toEqual({ applied: false, errorCode: 'doc_not_found' });
    expect(await versionCount(doc)).toBe(versions);
    expect(await cardOf(edit)).toMatchObject({ docState: 'trash', undo: { status: 'failed', code: 'doc_not_found', restored: 1, kept: 0 } });
  }, 60_000);
});
