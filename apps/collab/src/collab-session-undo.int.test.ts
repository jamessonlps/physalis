import { randomUUID } from 'node:crypto';
import { collabDocumentName, JOB_PAYLOAD_VERSION, WorkspaceId } from '@physalis/contracts';
import { DOC_OPS, openCollabStore, openCore, openQueueRuntime, type CollabDocKey, type OpenedCore } from '@physalis/core';
import {
  createAgentActor,
  createCoreFixture,
  endSession,
  grantAgentSession,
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
import { editBlocks, replaceValue } from './doc-diff.ts';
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
  fx = await createCoreFixture(testDb.db, 'Workspace of the undo in collab');
  agent = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Doc = CollabDocKey & { readonly ref: string };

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

const paragraph = (text: string) => [{ type: 'p', children: [{ text }] }];

async function storedText(doc: Doc): Promise<string> {
  const { current } = await opened.core.listDocVersions(fx.ctx, doc.ref, {});
  return (await opened.core.readDocVersion(fx.ctx, doc.ref, current ?? '', {})).contentMd.trim();
}

const append = async (grant: AgentGrant, doc: Doc, contentMd: string) => (await opened.core.appendToDoc(grant.ctx, doc.docItemId, { contentMd }, randomUUID())).response.operationId;
const replace = async (grant: AgentGrant, doc: Doc, oldText: string, newText: string) =>
  (await opened.core.editDoc(grant.ctx, doc.docItemId, { edits: [{ oldText, newText }] }, randomUUID())).response.operationId;

async function otherAgent(): Promise<AgentGrant> {
  const actor = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: `Another ${randomUUID()}` });
  return grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: actor.id });
}

async function undoSession(doc: Doc, sessionId: string = agent.sessionId) {
  await endSession(opened.core, fx.ctx, sessionId);
  const { response } = await opened.core.undoAgentSession(fx.ctx, sessionId, randomUUID());
  const { rows } = await testDb.pool.query<{ id: string }>(`SELECT id FROM doc_operations WHERE doc_item_id = $1 AND kind = 'undo' ORDER BY created_at DESC LIMIT 1`, [doc.docItemId]);
  return { response, undoId: rows[0]?.id ?? null };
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

async function versionCount(doc: Doc): Promise<number> {
  const { rows } = await testDb.pool.query<{ total: string }>(`SELECT count(*) AS total FROM doc_versions WHERE doc_item_id = $1`, [doc.docItemId]);
  return Number(rows[0]?.total ?? 0);
}

async function statusOf(operationId: string): Promise<{ applied: boolean; errorCode: string | null }> {
  const { rows } = await testDb.pool.query<{ applied: boolean; error_code: string | null }>(`SELECT applied_at IS NOT NULL AS applied, error_code FROM doc_operations WHERE id = $1`, [operationId]);
  return { applied: rows[0]?.applied ?? false, errorCode: rows[0]?.error_code ?? null };
}

describe('[collab:text-revert-acceptance] the session undo of the text through the collab', () => {
  it('[collab:text-revert-acceptance] through the queue: the appended text goes away from the open tab, in a version that names the session', async () => {
    const doc = await newDoc("The person's text.");
    const { port } = await startCollab({ queue: true });
    const tab = await openAs(port, doc);
    await append(agent, doc, 'Appended by the agent.');
    await waitFor(() => projectDocument(tab.document).markdown.includes('Appended by the agent.'), { timeoutMs: 30_000, description: 'the tab to receive the addition' });
    const { undoId } = await undoSession(doc);
    expect(undoId).not.toBeNull();
    await waitFor(() => projectDocument(tab.document).markdown === "The person's text.\n", { timeoutMs: 30_000, description: 'the tab to receive the undo' });
    await waitFor(async () => (await statusOf(undoId ?? '')).applied, { timeoutMs: 30_000, description: 'the undo to be applied' });
    const { items } = await opened.core.listDocVersions(fx.ctx, doc.ref, {});
    expect(items[0]).toMatchObject({ via: 'undo', current: true, origin: { kind: 'session', sessionId: agent.sessionId }, authors: [{ id: fx.actorId }] });
  }, 60_000);

  it('[collab:text-revert-acceptance] a replaced text goes back to the one from before', async () => {
    const doc = await newDoc('A.\n\nOld.\n\nC.');
    const { run } = await startCollab();
    await run(doc, await replace(agent, doc, 'Old.', 'New.'));
    expect(await storedText(doc)).toBe('A.\n\nNew.\n\nC.');
    const { undoId } = await undoSession(doc);
    await run(doc, undoId ?? '');
    expect(await statusOf(undoId ?? '')).toEqual({ applied: true, errorCode: null });
    expect(await storedText(doc)).toBe('A.\n\nOld.\n\nC.');
  }, 60_000);

  it('[collab:text-revert-acceptance] an append and an edit of the session both go back', async () => {
    const doc = await newDoc('A.\n\nB.');
    const { run } = await startCollab();
    await run(doc, await append(agent, doc, 'C.'));
    await run(doc, await replace(agent, doc, 'A.', 'A2.'));
    const { undoId } = await undoSession(doc);
    await run(doc, undoId ?? '');
    expect(await storedText(doc)).toBe('A.\n\nB.');
  }, 60_000);

  it('[collab:text-revert-acceptance] a passage someone changed after the session stays, the other goes back, as the preview said', async () => {
    const doc = await newDoc('A.\n\nX.\n\nB.\n\nY.\n\nC.');
    const { run } = await startCollab();
    await run(doc, await replace(agent, doc, 'A.', 'A1.'));
    await run(doc, await replace(agent, doc, 'C.', 'C1.'));
    const other = await otherAgent();
    await run(doc, await replace(other, doc, 'C1.', 'C1 from other.'));
    await endSession(opened.core, fx.ctx, agent.sessionId);
    const preview = await opened.core.previewUndoAgentSession(fx.ctx, agent.sessionId);
    expect(preview.docs.map((row) => [row.effect, row.reason, row.detail])).toEqual([
      ['restore', 'doc_text_by_session', { kind: 'doc_text', hunks: 1 }],
      ['preserve', 'doc_text_changed_after', { kind: 'doc_text', hunks: 1 }],
    ]);
    const { response } = await opened.core.undoAgentSession(fx.ctx, agent.sessionId, randomUUID());
    expect(response.docs).toEqual(preview.docs);
    const { rows } = await testDb.pool.query<{ id: string }>(`SELECT id FROM doc_operations WHERE doc_item_id = $1 AND kind = 'undo'`, [doc.docItemId]);
    await run(doc, rows[0]?.id ?? '');
    expect(await storedText(doc)).toBe('A.\n\nX.\n\nB.\n\nY.\n\nC1 from other.');
  }, 60_000);

  it('[collab:text-revert-acceptance] an edit of someone else between two operations of the session stays', async () => {
    const doc = await newDoc('A.\n\nX.\n\nM.\n\nY.\n\nD.');
    const { run } = await startCollab();
    await run(doc, await replace(agent, doc, 'A.', 'A1.'));
    await run(doc, await replace(await otherAgent(), doc, 'M.', 'M from other.'));
    await run(doc, await replace(agent, doc, 'D.', 'D1.'));
    const { undoId } = await undoSession(doc);
    await run(doc, undoId ?? '');
    expect(await storedText(doc)).toBe('A.\n\nX.\n\nM from other.\n\nY.\n\nD.');
  }, 60_000);

  it('[collab:text-revert-acceptance] only passages that changed: the undo is applied with nothing to bring back and makes no version', async () => {
    const doc = await newDoc('A.');
    const { run } = await startCollab();
    await run(doc, await append(agent, doc, 'From the agent.'));
    await run(doc, await replace(await otherAgent(), doc, 'From the agent.', 'Changed by other.'));
    const before = (await opened.core.listDocVersions(fx.ctx, doc.ref, {})).items.length;
    const { response, undoId } = await undoSession(doc);
    expect(response.docs.map((row) => row.reason)).toEqual(['doc_text_changed_after']);
    await run(doc, undoId ?? '');
    expect(await statusOf(undoId ?? '')).toEqual({ applied: true, errorCode: null });
    expect((await opened.core.listDocVersions(fx.ctx, doc.ref, {})).items).toHaveLength(before);
    expect(await storedText(doc)).toBe('A.\n\nChanged by other.');
  }, 60_000);

  it('[collab:text-revert-acceptance] a session operation still in the queue when the undo is asked: the collab applies it, then takes it out', async () => {
    const doc = await newDoc('A.');
    const { run } = await startCollab();
    await run(doc, await append(agent, doc, 'One.'));
    const pending = await append(agent, doc, 'Two.');
    const { response, undoId } = await undoSession(doc);
    expect(response.docs.map((row) => row.detail)).toEqual([{ kind: 'doc_text', hunks: 2 }]);
    await run(doc, pending);
    await run(doc, undoId ?? '');
    expect(await storedText(doc)).toBe('A.');
  }, 60_000);

  it('[collab:text-revert-acceptance] the same job run twice applies the undo once', async () => {
    const doc = await newDoc('A.');
    const { run } = await startCollab();
    await run(doc, await append(agent, doc, 'B.'));
    const { undoId } = await undoSession(doc);
    await run(doc, undoId ?? '');
    const versions = (await opened.core.listDocVersions(fx.ctx, doc.ref, {})).items.length;
    await run(doc, undoId ?? '');
    expect((await opened.core.listDocVersions(fx.ctx, doc.ref, {})).items).toHaveLength(versions);
    expect(await storedText(doc)).toBe('A.');
  }, 60_000);

  it('[collab:text-revert-acceptance] a failed operation of the session is skipped, the applied one goes back', async () => {
    const doc = await newDoc('A.');
    const { run } = await startCollab();
    const failed = await insertDocOperationRow(testDb.db, {
      workspaceId: doc.workspaceId,
      docItemId: doc.docItemId,
      actorId: fx.agentActorId,
      sessionId: agent.sessionId,
      kind: 'edit',
      contentMd: '',
      payload: { mode: 'replace_text', edits: [{ oldText: 'Does not exist.', newText: 'X.', replaceAll: false }] },
    });
    await run(doc, failed.id);
    expect((await statusOf(failed.id)).errorCode).toBe('text_not_found');
    await run(doc, await append(agent, doc, 'B.'));
    const { undoId } = await undoSession(doc);
    await run(doc, undoId ?? '');
    expect(await storedText(doc)).toBe('A.');
  }, 60_000);

  it('[collab:text-revert-acceptance] the tab types at the end while the undo waits: the passage in the middle goes back and the typing stays', async () => {
    const doc = await newDoc('A.\n\nMiddle.\n\nZ.');
    const { port, server, run } = await startCollab();
    const tab = await openAs(port, doc);
    await run(doc, await replace(agent, doc, 'Middle.', "Agent's middle."));
    await waitFor(() => projectDocument(tab.document).markdown.includes("Agent's middle."), { timeoutMs: 30_000, description: 'the tab to receive the edit' });
    const { undoId } = await undoSession(doc);
    appendValue(tab.document, paragraph('Typed afterwards.'));
    await waitFor(
      () => {
        const loaded = server.hocuspocus.documents.values().next().value;
        return loaded !== undefined && projectDocument(loaded).markdown.includes('Typed afterwards.');
      },
      { timeoutMs: 10_000, description: 'the server to have the new text' },
    );
    await run(doc, undoId ?? '');
    await waitFor(() => projectDocument(tab.document).markdown === 'A.\n\nMiddle.\n\nZ.\n\nTyped afterwards.\n', { timeoutMs: 30_000, description: 'the tab to receive the undo' });
  }, 60_000);

  it('[collab:text-revert-acceptance] an agent edit against the text the pending undo brings back is accepted and applied after it', async () => {
    const doc = await newDoc('A.\n\nOld.\n\nC.');
    const { run } = await startCollab();
    await run(doc, await replace(agent, doc, 'Old.', 'New.'));
    const { undoId } = await undoSession(doc);
    const after = await replace(await otherAgent(), doc, 'Old.', 'Revised.');
    await run(doc, undoId ?? '');
    await run(doc, after);
    expect(await statusOf(after)).toEqual({ applied: true, errorCode: null });
    expect(await storedText(doc)).toBe('A.\n\nRevised.\n\nC.');
  }, 60_000);

  it('[collab:text-revert-acceptance] the version of the undo compared with the previous one shows what the session had written', async () => {
    const doc = await newDoc('A.');
    const { run } = await startCollab();
    await run(doc, await append(agent, doc, 'From the session.'));
    const { undoId } = await undoSession(doc);
    await run(doc, undoId ?? '');
    const { current } = await opened.core.listDocVersions(fx.ctx, doc.ref, {});
    const read = await opened.core.readDocVersion(fx.ctx, doc.ref, current ?? '', { compare: 'previous' });
    expect(read.version.via).toBe('undo');
    expect(read.hunks.map((hunk) => [hunk.kind, hunk.before.map((block) => block.markdown), hunk.after.length])).toEqual([['removed', ['From the session.'], 0]]);
  }, 60_000);

  it('[collab:text-revert-acceptance] the acceptance criterion: the deleted paragraph comes back, the appended one goes away and what the person changed in her tab stays', async () => {
    const doc = await newDoc('Intro.\n\nDelete.\n\nMiddle.\n\nReplace.\n\nEnd.');
    const { port, server, run } = await startCollab();
    const tab = await openAs(port, doc);
    await run(doc, (await opened.core.editDoc(agent.ctx, doc.docItemId, { contentMd: 'Intro.\n\nMiddle.\n\nReplaced by the agent.\n\nEnd.' }, randomUUID())).response.operationId);
    await run(doc, await append(agent, doc, 'Appended by the agent.'));
    await waitFor(() => projectDocument(tab.document).markdown.includes('Appended by the agent.'), { timeoutMs: 30_000, description: 'the tab to receive the agent' });
    await personTypes(tab, server, doc, 'Intro.\n\nMiddle.\n\nReplaced by the person.\n\nEnd.\n\nAppended by the agent.');
    await waitFor(async () => (await storedText(doc)).includes('Replaced by the person.'), { timeoutMs: 10_000, description: 'the version of the person to be saved' });
    const { response, undoId } = await undoSession(doc);
    expect(response.docs.map((row) => [row.effect, row.reason, row.detail])).toEqual([
      ['restore', 'doc_text_by_session', { kind: 'doc_text', hunks: 2 }],
      ['preserve', 'doc_text_changed_after', { kind: 'doc_text', hunks: 1 }],
    ]);
    await run(doc, undoId ?? '');
    await waitFor(() => projectDocument(tab.document).markdown === 'Intro.\n\nDelete.\n\nMiddle.\n\nReplaced by the person.\n\nEnd.\n', { timeoutMs: 30_000, description: 'the tab to receive the undo' });
    const { items } = await opened.core.listDocVersions(fx.ctx, doc.ref, {});
    expect(items[0]).toMatchObject({ via: 'undo', current: true, origin: { kind: 'session', sessionId: agent.sessionId }, authors: [{ id: fx.actorId }] });
  }, 60_000);

  it('[collab:text-revert-acceptance] the person types in the block that goes back while the undo waits: her block stays', async () => {
    const doc = await newDoc('A.\n\nMiddle.\n\nZ.');
    const { port, server, run } = await startCollab();
    const tab = await openAs(port, doc);
    await run(doc, await replace(agent, doc, 'Middle.', "Agent's middle."));
    await waitFor(() => projectDocument(tab.document).markdown.includes("Agent's middle."), { timeoutMs: 30_000, description: 'the tab to receive the edit' });
    const { response, undoId } = await undoSession(doc);
    expect(response.docs.map((row) => row.reason)).toEqual(['doc_text_by_session']);
    await personTypes(tab, server, doc, 'A.\n\nMiddle from the agent, and of the person.\n\nZ.');
    await run(doc, undoId ?? '');
    expect(await statusOf(undoId ?? '')).toEqual({ applied: true, errorCode: null });
    expect(projectDocument(tab.document).markdown).toBe('A.\n\nMiddle from the agent, and of the person.\n\nZ.\n');
  }, 60_000);

  it('[collab:text-revert-acceptance] two sessions in the same doc: only the text of the undone session goes back', async () => {
    const doc = await newDoc('A.\n\nX.\n\nB.');
    const { run } = await startCollab();
    await run(doc, await append(agent, doc, 'From this session.'));
    await run(doc, await replace(await otherAgent(), doc, 'A.', 'A from another session.'));
    const { undoId } = await undoSession(doc);
    await run(doc, undoId ?? '');
    expect(await storedText(doc)).toBe('A from another session.\n\nX.\n\nB.');
  }, 60_000);

  it('[collab:text-revert-acceptance] an append followed by an edit of the same block by the session: both go back', async () => {
    const doc = await newDoc('A.');
    const { run } = await startCollab();
    await run(doc, await append(agent, doc, 'Appended.'));
    await run(doc, await replace(agent, doc, 'Appended.', 'Appended and revised.'));
    expect(await storedText(doc)).toBe('A.\n\nAppended and revised.');
    const { undoId } = await undoSession(doc);
    await run(doc, undoId ?? '');
    expect(await storedText(doc)).toBe('A.');
  }, 60_000);

  it('[collab:text-revert-acceptance] the person restored a version after the session: the passage the restore changed stays, the other goes back', async () => {
    const doc = await newDoc('A.\n\nX.\n\nB.');
    const { run } = await startCollab();
    await run(doc, await replace(agent, doc, 'A.', 'A1.'));
    await run(doc, await replace(agent, doc, 'B.', 'B1.'));
    const list = await opened.core.listDocVersions(fx.ctx, doc.ref, {});
    const afterFirst = list.items[1];
    if (afterFirst === undefined) throw new Error('missing version');
    const { response: restored } = await opened.core.restoreDocVersion(fx.ctx, doc.ref, afterFirst.id, { baseVersionId: list.current ?? '' }, randomUUID());
    await run(doc, restored.operationId);
    expect(await storedText(doc)).toBe('A1.\n\nX.\n\nB.');
    const { response, undoId } = await undoSession(doc);
    expect(response.docs.map((row) => [row.reason, row.detail])).toEqual([
      ['doc_text_by_session', { kind: 'doc_text', hunks: 1 }],
      ['doc_text_changed_after', { kind: 'doc_text', hunks: 1 }],
    ]);
    await run(doc, undoId ?? '');
    expect(await storedText(doc)).toBe('A.\n\nX.\n\nB.');
  }, 60_000);

  it('[collab:text-revert-acceptance] the undo and then the restore of the version from before it: the text of the session comes back whole', async () => {
    const doc = await newDoc('A.\n\nOld.');
    const { run } = await startCollab();
    await run(doc, await replace(agent, doc, 'Old.', 'New.'));
    await run(doc, await append(agent, doc, 'From the session.'));
    const { undoId } = await undoSession(doc);
    await run(doc, undoId ?? '');
    expect(await storedText(doc)).toBe('A.\n\nOld.');
    const list = await opened.core.listDocVersions(fx.ctx, doc.ref, {});
    const beforeUndo = list.items[1];
    if (beforeUndo === undefined) throw new Error('missing version');
    const { response } = await opened.core.restoreDocVersion(fx.ctx, doc.ref, beforeUndo.id, { baseVersionId: list.current ?? '' }, randomUUID());
    await run(doc, response.operationId);
    expect(await storedText(doc)).toBe('A.\n\nNew.\n\nFrom the session.');
    expect((await opened.core.listDocVersions(fx.ctx, doc.ref, {})).items.map((version) => version.via).slice(0, 2)).toEqual(['restore', 'undo']);
  }, 60_000);

  it('[collab:text-revert-acceptance] the doc sent to the "Trash" between the undo and its application: doc_not_found, with no version', async () => {
    const doc = await newDoc('A.');
    const { run } = await startCollab();
    await run(doc, await append(agent, doc, 'B.'));
    const { undoId } = await undoSession(doc);
    await opened.core.deleteDoc(fx.ctx, doc.docItemId, randomUUID());
    const versions = await versionCount(doc);
    await run(doc, undoId ?? '');
    expect(await statusOf(undoId ?? '')).toEqual({ applied: false, errorCode: 'doc_not_found' });
    expect(await versionCount(doc)).toBe(versions);
  }, 60_000);

  it('[collab:text-revert-acceptance] the doc the session edited and archived: the undo brings it back and the collab then brings back its text', async () => {
    const doc = await newDoc('A.');
    const { run } = await startCollab();
    await run(doc, await append(agent, doc, 'B.'));
    await opened.core.agentArchiveDoc(agent.ctx, doc.ref, randomUUID());
    const { response, undoId } = await undoSession(doc);
    expect(response.docs.map((row) => row.reason)).toEqual(['archived_by_session', 'doc_text_by_session']);
    await run(doc, undoId ?? '');
    expect(await statusOf(undoId ?? '')).toEqual({ applied: true, errorCode: null });
    expect(await storedText(doc)).toBe('A.');
  }, 60_000);
});
