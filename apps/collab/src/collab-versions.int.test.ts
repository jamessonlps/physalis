import { randomUUID } from 'node:crypto';
import { JOB_PAYLOAD_VERSION, WorkspaceId } from '@physalis/contracts';
import { DOC_OPS, openCollabStore, openCore, openQueueRuntime, type CollabDocKey, type OpenedCore } from '@physalis/core';
import {
  createAgentActor,
  createChatConversation,
  createCoreFixture,
  grantAgentSession,
  insertChatMessage,
  insertDocOperationRow,
  openPersonSession,
  openTestDb,
  waitFor,
  type AgentGrant,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { memoryLog } from '../test-kit/harness.ts';
import { ORIGIN, openTab, type Tab } from '../test-kit/tabs.ts';
import { createDocOpsHandler } from './operations.ts';
import { appendValue, projectDocument } from './projections.ts';
import { createCollabServer } from './server.ts';

let testDb: TestDb;
let opened: OpenedCore;
let fx: CoreFixture;
let agent: AgentGrant;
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
  fx = await createCoreFixture(testDb.db, 'Workspace of the history in collab');
  agent = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function newDoc(contentMd: string): Promise<CollabDocKey & { ref: string }> {
  const { response } = await opened.core.createDoc(fx.ctx, { title: 'Doc', location: { kind: 'space', id: fx.spaceId }, contentMd }, `doc-${randomUUID()}`);
  return { workspaceId: WorkspaceId.parse(fx.workspaceId), docItemId: response.id, ref: response.ref };
}

async function startCollab(options: { readonly queue: boolean; readonly debounceMs?: number } = { queue: true }) {
  const log = memoryLog();
  const store = openCollabStore(testDb.connectionString);
  const server = createCollabServer({ store, allowedOrigins: [ORIGIN], debounceMs: options.debounceMs ?? 50, idleUnloadMs: 600_000, health: () => Promise.resolve(true), log });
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

const paragraph = (text: string) => [{ type: 'p', children: [{ text }] }];

async function vias(doc: CollabDocKey & { readonly ref: string }): Promise<string[]> {
  return (await opened.core.listDocVersions(fx.ctx, doc.ref, {})).items.map((item) => item.via).reverse();
}

describe('[collab:version-acceptance] the history through the collab and the queue', () => {
  it('[collab:version-acceptance] the baseline, the person typing, the agent edit and the whole restore, which reaches the open tab', async () => {
    const doc = await newDoc('Original text.');
    const { port } = await startCollab();
    const tab = await openAs(port, doc);
    await waitFor(async () => (await vias(doc)).length === 1, { timeoutMs: 10_000, description: 'the first version' });

    appendValue(tab.document, paragraph('Written by the person.'));
    await waitFor(async () => (await vias(doc)).length === 2, { timeoutMs: 10_000, description: 'the version of the person' });

    const edit = await opened.core.editDoc(agent.ctx, doc.docItemId, { edits: [{ oldText: 'Original text.', newText: 'Agent text.' }] }, `edit-${randomUUID()}`);
    await waitFor(() => projectDocument(tab.document).markdown.includes('Agent text.'), { timeoutMs: 30_000, description: 'the tab to receive the edit' });
    await waitFor(async () => (await vias(doc)).length === 3, { timeoutMs: 10_000, description: 'the version from the agent' });

    const list = await opened.core.listDocVersions(fx.ctx, doc.ref, {});
    expect(list.items.map((item) => [item.via, item.authors.map((author) => author.id)])).toEqual([
      ['mcp', [fx.agentActorId]],
      ['editor', [fx.actorId]],
      ['baseline', [fx.actorId]],
    ]);
    expect(list.items[0]?.origin).toMatchObject({ kind: 'session', sessionId: agent.sessionId });
    expect(edit.response.status).toBe('queued');

    const baseline = list.items[2];
    if (baseline === undefined) throw new Error('missing baseline');
    const { response } = await opened.core.restoreDocVersion(fx.ctx, doc.ref, baseline.id, { baseVersionId: list.current ?? '' }, `restore-${randomUUID()}`);
    await waitFor(async () => (await opened.core.readDocRestore(fx.ctx, doc.ref, response.operationId)).state === 'applied', { timeoutMs: 30_000, description: 'the restore to be applied' });
    await waitFor(() => projectDocument(tab.document).markdown === 'Original text.\n', { timeoutMs: 30_000, description: 'the tab to receive the restore' });
    const outcome = await opened.core.readDocRestore(fx.ctx, doc.ref, response.operationId);
    const after = await opened.core.listDocVersions(fx.ctx, doc.ref, {});
    expect(outcome).toMatchObject({ state: 'applied', versionId: after.current, previousVersionId: list.current });
    expect(after.items[0]).toMatchObject({ via: 'restore', origin: { kind: 'restore', versionId: baseline.id, seq: 1 }, authors: [{ id: fx.actorId }] });
    expect((await opened.core.getDoc(fx.ctx, doc.ref)).updatedByActorId).toBe(fx.actorId);
  }, 60_000);

  it('[collab:version-acceptance] one passage comes back and the rest stays; a passage moved by typing after the comparison fails with changed_after', async () => {
    const doc = await newDoc('First.\n\nSecond.\n\nMiddle.\n\nThird.');
    const { port, server, run } = await startCollab({ queue: false });
    const tab = await openAs(port, doc);
    await waitFor(async () => (await vias(doc)).length === 1, { timeoutMs: 10_000, description: 'the first version' });
    const edit = await opened.core.editDoc(agent.ctx, doc.docItemId, { edits: [{ oldText: 'Second.', newText: 'Second, changed.' }, { oldText: 'Third.', newText: 'Third, changed.' }] }, `edit-${randomUUID()}`);
    await run(doc, edit.response.operationId);

    const list = await opened.core.listDocVersions(fx.ctx, doc.ref, {});
    const baseline = list.items[1];
    if (baseline === undefined) throw new Error('missing baseline');
    const compared = await opened.core.readDocVersion(fx.ctx, doc.ref, baseline.id, { compare: 'current' });
    const second = compared.hunks.find((hunk) => hunk.before.some((block) => block.markdown === 'Second.'));
    if (second === undefined) throw new Error('missing passage');
    const { response } = await opened.core.restoreDocVersion(fx.ctx, doc.ref, baseline.id, { baseVersionId: list.current ?? '', hunks: [second.id] }, `restore-${randomUUID()}`);
    await run(doc, response.operationId);
    expect(await opened.core.readDocRestore(fx.ctx, doc.ref, response.operationId)).toMatchObject({ state: 'applied' });
    await waitFor(() => projectDocument(tab.document).markdown === 'First.\n\nSecond.\n\nMiddle.\n\nThird, changed.\n', { timeoutMs: 30_000, description: 'the tab to receive only the passage' });

    const current = (await opened.core.listDocVersions(fx.ctx, doc.ref, {})).current ?? '';
    const again = await opened.core.readDocVersion(fx.ctx, doc.ref, baseline.id, { compare: 'current' });
    const third = again.hunks.find((hunk) => hunk.before.some((block) => block.markdown === 'Third.'));
    if (third === undefined) throw new Error('missing passage');
    const refused = await opened.core.restoreDocVersion(fx.ctx, doc.ref, baseline.id, { baseVersionId: current, hunks: [third.id] }, `restore-${randomUUID()}`);
    appendValue(tab.document, paragraph('Typed afterwards.'));
    await waitFor(() => {
      const loaded = server.hocuspocus.documents.values().next().value;
      return loaded !== undefined && projectDocument(loaded).markdown.includes('Typed afterwards.');
    }, { timeoutMs: 10_000, description: 'the server to have the new text' });
    await run(doc, refused.response.operationId);
    expect(await opened.core.readDocRestore(fx.ctx, doc.ref, refused.response.operationId)).toEqual({ state: 'failed', errorCode: 'changed_after', versionId: null, previousVersionId: null });
    expect(projectDocument(tab.document).markdown).toContain('Third, changed.');
  }, 60_000);

  it('[collab:version-acceptance] the same with an operation of the Brain: its version is via brain, the one before has the paragraph and the person brings it back', async () => {
    const doc = await newDoc('First.\n\nDeleted by the Brain.\n\nLast.');
    const { port, run } = await startCollab({ queue: false });
    const tab = await openAs(port, doc);
    await waitFor(async () => (await vias(doc)).length === 1, { timeoutMs: 10_000, description: 'the first version' });
    const brain = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Brain', systemKey: 'brain' });
    const { item: conversation } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId });
    const message = await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: conversation.id, role: 'assistant' });
    const operation = await insertDocOperationRow(testDb.db, {
      workspaceId: doc.workspaceId,
      docItemId: doc.docItemId,
      actorId: brain.id,
      kind: 'edit',
      contentMd: '',
      payload: { mode: 'replace_doc', contentMd: 'First.\n\nLast.' },
      key: `${message.id}:1`,
    });
    await run(doc, operation.id);
    await waitFor(() => !projectDocument(tab.document).markdown.includes('Deleted by the Brain.'), { timeoutMs: 30_000, description: 'the tab to receive the edit of the Brain' });

    const list = await opened.core.listDocVersions(fx.ctx, doc.ref, {});
    expect(list.items.map((item) => [item.via, item.authors.map((author) => author.id)])).toEqual([
      ['brain', [brain.id]],
      ['baseline', [fx.actorId]],
    ]);
    expect(list.items[0]?.origin).toEqual({ kind: 'brain', conversationId: conversation.id, messageId: message.id });
    const before = list.items[1];
    if (before === undefined) throw new Error('missing baseline');
    expect((await opened.core.readDocVersion(fx.ctx, doc.ref, before.id, {})).contentMd).toContain('Deleted by the Brain.');
    const { response } = await opened.core.restoreDocVersion(fx.ctx, doc.ref, before.id, { baseVersionId: list.current ?? '' }, `restore-${randomUUID()}`);
    await run(doc, response.operationId);
    await waitFor(() => projectDocument(tab.document).markdown === 'First.\n\nDeleted by the Brain.\n\nLast.\n', { timeoutMs: 30_000, description: 'the paragraph returns to the tab' });
    expect((await opened.core.listDocVersions(fx.ctx, doc.ref, {})).items[0]).toMatchObject({ via: 'restore', origin: { kind: 'restore', versionId: before.id } });
  }, 60_000);

  it('[collab:version-acceptance] a doc created by the agent and edited before anyone opened it: the baseline has the paragraph, and the restore runs with no tab open', async () => {
    const created = await opened.core.createAgentDoc(agent.ctx, { title: "The agent's doc", location: { kind: 'space', id: fx.spaceId }, contentMd: 'Stays.\n\nThe agent deletes.' }, `doc-${randomUUID()}`);
    const doc = { workspaceId: WorkspaceId.parse(fx.workspaceId), docItemId: created.response.id, ref: created.response.ref };
    const { run } = await startCollab({ queue: false });
    const edit = await opened.core.editDoc(agent.ctx, doc.docItemId, { contentMd: 'Stays.' }, `edit-${randomUUID()}`);
    await run(doc, edit.response.operationId);
    const list = await opened.core.listDocVersions(fx.ctx, doc.ref, {});
    expect(list.items.map((item) => item.via)).toEqual(['mcp', 'baseline']);
    const baseline = list.items[1];
    if (baseline === undefined) throw new Error('missing baseline');
    expect((await opened.core.readDocVersion(fx.ctx, doc.ref, baseline.id, {})).contentMd).toContain('The agent deletes.');
    expect((await opened.core.readDocVersion(fx.ctx, doc.ref, list.current ?? '', {})).contentMd).not.toContain('The agent deletes.');

    const { response } = await opened.core.restoreDocVersion(fx.ctx, doc.ref, baseline.id, { baseVersionId: list.current ?? '' }, `restore-${randomUUID()}`);
    await run(doc, response.operationId);
    expect(await opened.core.readDocRestore(fx.ctx, doc.ref, response.operationId)).toMatchObject({ state: 'applied' });
    await waitFor(async () => (await opened.core.getDoc(fx.ctx, doc.ref)).contentMd.includes('The agent deletes.'), { timeoutMs: 30_000, description: 'the doc gets the paragraph back' });
    expect((await vias(doc)).at(-1)).toBe('restore');
  }, 60_000);

  it('[collab:version-acceptance] a tab types and the agent edits before the debounce: the editor version, with the tab author, comes before the agent one', async () => {
    const doc = await newDoc('Original text.');
    const { port, server, run } = await startCollab({ queue: false, debounceMs: 60_000 });
    const tab = await openAs(port, doc);
    await waitFor(async () => (await vias(doc)).length === 1, { timeoutMs: 10_000, description: 'the first version' });
    appendValue(tab.document, paragraph('Typed just now.'));
    await waitFor(
      () => {
        const loaded = server.hocuspocus.documents.values().next().value;
        return loaded !== undefined && projectDocument(loaded).markdown.includes('Typed just now.');
      },
      { timeoutMs: 10_000, description: 'the server has the typed text' },
    );
    expect(await vias(doc)).toEqual(['baseline']);
    const edit = await opened.core.editDoc(agent.ctx, doc.docItemId, { edits: [{ oldText: 'Original text.', newText: 'Agent text.' }] }, `edit-${randomUUID()}`);
    await run(doc, edit.response.operationId);
    const list = await opened.core.listDocVersions(fx.ctx, doc.ref, {});
    expect(list.items.map((item) => [item.via, item.authors.map((author) => author.id)])).toEqual([
      ['mcp', [fx.agentActorId]],
      ['editor', [fx.actorId]],
      ['baseline', [fx.actorId]],
    ]);
    const typed = list.items[1];
    if (typed === undefined) throw new Error('missing editor version');
    expect((await opened.core.readDocVersion(fx.ctx, doc.ref, typed.id, {})).contentMd).toBe('Original text.\n\nTyped just now.\n');
  }, 60_000);
});
