import { AgentSessionId, DocOperationId } from '@physalis/contracts';
import {
  brainDocEditKit,
  createCoreFixture,
  createUserActor,
  domainErrorOf,
  grantAgentSession,
  insertDocOperationRow,
  openTestDb,
  type BrainDocEditKit,
  type CoreFixture,
  type KitDoc,
  type TestDb,
} from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';
import type { CollabStore } from '../domain/collab.ts';
import { createCollabStore } from './collab-store.ts';
import { readPendingDocState } from './docs-pending.ts';
import { readOperationRevertInput, readOperationTextOperations, readSessionTextOperations } from './session-text-versions.ts';

let testDb: TestDb;
let core: ApiCore;
let store: CollabStore;
let fx: CoreFixture;
let kit: BrainDocEditKit;

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  core = createCore(testDb.db, { jobQueue: { enqueueInTransaction: () => Promise.resolve(null) } });
  store = createCollabStore(testDb.db);
  kit = brainDocEditKit({ db: testDb.db, core, store, fx: () => fx });
});

afterAll(async () => {
  await store.close();
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the undo of an edit');
});

const readOperation = (doc: KitDoc, operationId: string) =>
  testDb.db.transaction((tx) => readOperationTextOperations(tx, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, operationId: DocOperationId.parse(operationId) }));

async function undoRow(doc: KitDoc, payload: Record<string, unknown>): Promise<DocOperationId> {
  const row = await insertDocOperationRow(testDb.db, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, actorId: fx.actorId, kind: 'undo', contentMd: '', payload });
  return DocOperationId.parse(row.id);
}

async function appliedEdit(doc: KitDoc, oldText: string, newText: string, after: string) {
  const answer = await kit.streamingAnswer();
  const edit = await kit.edit(answer, 1, { ref: doc.ref, edits: [{ oldText, newText }] });
  await kit.applies(doc, edit.operationId, after);
  return { ...edit, answer };
}

const pending = (doc: KitDoc) => inTransaction(testDb.db, (tx) => readPendingDocState(tx, doc.workspaceId, doc.id));

describe('[core:brain-revert-store] the versions of one Brain doc edit', () => {
  it('[core:brain-revert-store] the applied operation comes with its version and the version below it', async () => {
    const doc = await kit.newDoc('A.\n\nOld.');
    const { operationId } = await appliedEdit(doc, 'Old.', 'New.', 'A.\n\nNew.');
    const [read] = await readOperation(doc, operationId);
    expect(read?.kind === 'versioned' ? [read.operationId, read.before?.digest.map((block) => block.markdown), read.after.digest.map((block) => block.markdown)] : read).toEqual([
      operationId,
      ['A.', 'Old.'],
      ['A.', 'New.'],
    ]);
  });

  it('[core:brain-revert-store] the operation still in the queue is pending', async () => {
    const doc = await kit.newDoc('A.\n\nOld.');
    const { operationId } = await kit.edit(await kit.streamingAnswer(), 1, { ref: doc.ref, edits: [{ oldText: 'Old.', newText: 'New.' }] });
    expect(await readOperation(doc, operationId)).toEqual([{ kind: 'pending', operationId }]);
  });

  it('[core:brain-revert-store] the operation the collab failed is skipped', async () => {
    const doc = await kit.newDoc('A.\n\nOld.');
    const { operationId } = await kit.edit(await kit.streamingAnswer(), 1, { ref: doc.ref, edits: [{ oldText: 'Old.', newText: 'New.' }] });
    await kit.fails(doc, operationId, 'text_not_found');
    expect(await readOperation(doc, operationId)).toEqual([{ kind: 'skipped', operationId }]);
  });

  it('[core:brain-revert-store] with no version below the operation, "before" is null and the plan input counts it as without a version', async () => {
    const doc = await kit.newDoc('A.\n\nOld.');
    const { operationId } = await appliedEdit(doc, 'Old.', 'New.', 'A.\n\nNew.');
    await testDb.db.execute(`delete from doc_version_authors where version_id in (select id from doc_versions where doc_item_id = '${doc.id}' and via = 'baseline')`);
    await testDb.db.execute(`delete from doc_versions where doc_item_id = '${doc.id}' and via = 'baseline'`);
    const [read] = await readOperation(doc, operationId);
    expect(read?.kind === 'versioned' ? read.before : read).toBeNull();
    const input = await testDb.db.transaction((tx) => readOperationRevertInput(tx, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, operationId }));
    expect(input.operations).toEqual([{ kind: 'skipped', operationId }]);
  });

  it('[core:brain-revert-store] an operation of another origin in the same doc does not enter', async () => {
    const doc = await kit.newDoc('A.\n\nOld.');
    const { operationId } = await appliedEdit(doc, 'Old.', 'New.', 'A.\n\nNew.');
    const other = await appliedEdit(doc, 'A.', 'A2.', 'A2.\n\nNew.');
    expect((await readOperation(doc, operationId)).map((read) => read.operationId)).toEqual([operationId]);
    expect((await readOperation(doc, other.operationId)).map((read) => read.operationId)).toEqual([other.operationId]);
    const elsewhere = await kit.newDoc('X.');
    expect(await readOperation(elsewhere, operationId)).toEqual([]);
  });

  it('[core:brain-revert-store] the reading by session stays the same with a Brain edit in the same doc', async () => {
    const doc = await kit.newDoc('A.');
    const sessionId = AgentSessionId.parse((await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId })).sessionId);
    const agentRow = await insertDocOperationRow(testDb.db, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, actorId: fx.agentActorId, sessionId });
    await kit.applies(doc, agentRow.id, 'A.\n\nFrom the agent.');
    await appliedEdit(doc, 'A.', 'A2.', 'A2.\n\nFrom the agent.');
    const read = await testDb.db.transaction((tx) => readSessionTextOperations(tx, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, sessionId, createdBefore: null }));
    expect(read.map((operation) => [operation.kind, operation.operationId])).toEqual([['versioned', agentRow.id]]);
  });

  it('[core:brain-revert-store] the collab port reads the operation alone, and a pending undo with the operation comes as undo', async () => {
    const doc = await kit.newDoc('A.\n\nOld.');
    const { operationId } = await appliedEdit(doc, 'Old.', 'New.', 'A.\n\nNew.');
    const undo = await undoRow(doc, { operationId });
    expect(await store.readOperationTextVersions({ workspaceId: doc.workspaceId, docItemId: doc.docItemId, operationId })).toEqual(await readOperation(doc, operationId));
    expect(await store.pendingOperations(doc)).toEqual([{ id: undo, actorId: fx.actorId, kind: 'undo', payload: { operationId } }]);
  });

  it('[core:brain-revert-store] a pending undo with the session and the operation together is unsupported, and the queue goes on', async () => {
    const doc = await kit.newDoc('A.\n\nOld.');
    const { operationId } = await appliedEdit(doc, 'Old.', 'New.', 'A.\n\nNew.');
    const broken = await undoRow(doc, { sessionId: randomUUID(), operationId });
    const next = await undoRow(doc, { operationId });
    expect(await store.pendingOperations(doc)).toEqual([
      { id: broken, kind: 'unsupported' },
      { id: next, actorId: fx.actorId, kind: 'undo', payload: { operationId } },
    ]);
  });

  it('[core:brain-revert-store] the undo version of a Brain edit has the Brain origin with the conversation, for its author', async () => {
    const doc = await kit.newDoc('A.\n\nOld.');
    const { operationId, answer } = await appliedEdit(doc, 'Old.', 'New.', 'A.\n\nNew.');
    await kit.applies(doc, await undoRow(doc, { operationId }), 'A.\n\nOld.');
    const { items } = await core.listDocVersions(fx.ctx, doc.ref, {});
    expect(items[0]).toMatchObject({ via: 'undo', current: true, origin: { kind: 'brain', conversationId: answer.conversationId, messageId: answer.messageId } });
    expect(items[0]?.authors.map((author) => author.id)).toEqual([fx.actorId]);
    const read = await core.readDocVersion(fx.ctx, doc.ref, items[0]?.id ?? '', { compare: 'previous' });
    expect(read.version.origin).toEqual(items[0]?.origin);
  });

  it('[core:brain-revert-store] for another person of the workspace, the Brain origin of the undo version has no conversation', async () => {
    const doc = await kit.newDoc('A.\n\nOld.');
    const { operationId } = await appliedEdit(doc, 'Old.', 'New.', 'A.\n\nNew.');
    await kit.applies(doc, await undoRow(doc, { operationId }), 'A.\n\nOld.');
    const { actor } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId });
    const { items } = await core.listDocVersions({ workspaceId: fx.workspaceId, actorId: actor.id }, doc.ref, {});
    expect(items[0]?.origin).toEqual({ kind: 'brain', conversationId: null, messageId: null });
  });

  it('[core:brain-revert-store] with the conversation deleted, the Brain origin of the undo version has no conversation', async () => {
    const doc = await kit.newDoc('A.\n\nOld.');
    const { operationId, answer } = await appliedEdit(doc, 'Old.', 'New.', 'A.\n\nNew.');
    await kit.applies(doc, await undoRow(doc, { operationId }), 'A.\n\nOld.');
    await core.deleteConversation(fx.ctx, answer.conversationId, randomUUID());
    const { items } = await core.listDocVersions(fx.ctx, doc.ref, {});
    expect(items[0]?.origin).toEqual({ kind: 'brain', conversationId: null, messageId: null });
  });

  it('[core:brain-revert-store] an undo version whose operation is not a uuid has no origin, and the page still comes', async () => {
    const doc = await kit.newDoc('A.');
    await kit.applies(doc, await undoRow(doc, { operationId: 'not a uuid' }), 'A.\n\nB.');
    const { items } = await core.listDocVersions(fx.ctx, doc.ref, {});
    expect(items.map((version) => [version.via, version.origin])).toEqual([
      ['undo', { kind: 'none' }],
      ['baseline', { kind: 'none' }],
    ]);
  });

  it('[core:brain-revert-store] an undo version of an operation whose key is not a Brain message has no origin, never a Brain one', async () => {
    const doc = await kit.newDoc('A.');
    const agentRow = await insertDocOperationRow(testDb.db, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, actorId: fx.agentActorId });
    await kit.applies(doc, agentRow.id, 'A.\n\nB.');
    await kit.applies(doc, await undoRow(doc, { operationId: agentRow.id }), 'A.');
    const { items } = await core.listDocVersions(fx.ctx, doc.ref, {});
    expect(items[0]).toMatchObject({ via: 'undo', origin: { kind: 'none' } });
  });

  it('[core:brain-revert-store] a pending undo of an operation moves the base of a restore (conflict revision); once applied, the restore goes in', async () => {
    const doc = await kit.newDoc('A.\n\nOld.');
    const { operationId } = await appliedEdit(doc, 'Old.', 'New.', 'A.\n\nNew.');
    const undo = await undoRow(doc, { operationId });
    const before = await core.listDocVersions(fx.ctx, doc.ref, {});
    const baseline = before.items.at(-1)?.id ?? '';
    expect(await domainErrorOf(core.restoreDocVersion(fx.ctx, doc.ref, baseline, { baseVersionId: before.current ?? '' }, randomUUID()))).toEqual({ kind: 'conflict', reason: 'revision' });
    await kit.applies(doc, undo, 'A.\n\nOld.');
    const after = await core.listDocVersions(fx.ctx, doc.ref, {});
    const brainVersion = after.items.find((version) => version.via === 'brain')?.id ?? '';
    const { response } = await core.restoreDocVersion(fx.ctx, doc.ref, brainVersion, { baseVersionId: after.current ?? '' }, randomUUID());
    expect(await store.pendingOperations(doc)).toEqual([expect.objectContaining({ id: response.operationId, kind: 'restore' })]);
  });

  it('[core:brain-revert-store] the pre-flight with a pending undo of an operation and nothing pending before it stacks the revert', async () => {
    const doc = await kit.newDoc('A.\n\nP.\n\nB.');
    const { operationId } = await appliedEdit(doc, '\n\nP.', '', 'A.\n\nB.');
    await undoRow(doc, { operationId });
    const state = await pending(doc);
    expect(state.pending).toEqual([{ kind: 'edit', payload: { mode: 'replace_doc', contentMd: 'A.\n\nP.\n\nB.' } }]);
    expect(state.effectiveMd).toBe('A.\n\nP.\n\nB.');
  });

  it('[core:brain-revert-store] the pre-flight with an MCP edit pending before the undo does not stack it, and the MCP text stays in the effective doc', async () => {
    const doc = await kit.newDoc('A.\n\nP.\n\nB.');
    const { operationId } = await appliedEdit(doc, '\n\nP.', '', 'A.\n\nB.');
    const sessionId = AgentSessionId.parse((await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId })).sessionId);
    await insertDocOperationRow(testDb.db, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, actorId: fx.agentActorId, sessionId, contentMd: 'From the agent.' });
    await undoRow(doc, { operationId });
    const state = await pending(doc);
    expect(state.pending).toEqual([{ kind: 'append', contentMd: 'From the agent.' }]);
    expect(state.effectiveMd).toContain('From the agent.');
    expect(state.effectiveMd).not.toContain('P.');
  });

  it('[core:brain-revert-store] two pending undos of two edits of the same doc: the second does not stack, the first comes before it in the queue', async () => {
    const doc = await kit.newDoc('A.\n\nX.\n\nB.');
    const first = await appliedEdit(doc, 'A.', 'A2.', 'A2.\n\nX.\n\nB.');
    const second = await appliedEdit(doc, 'B.', 'B2.', 'A2.\n\nX.\n\nB2.');
    await undoRow(doc, { operationId: first.operationId });
    await undoRow(doc, { operationId: second.operationId });
    const state = await pending(doc);
    expect(state.pending).toEqual([{ kind: 'edit', payload: { mode: 'replace_doc', contentMd: 'A.\n\nX.\n\nB2.' } }]);
  });
});
