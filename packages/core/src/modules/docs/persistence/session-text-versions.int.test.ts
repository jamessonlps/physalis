import { ActorId, AgentSessionId, DocOperationId, WorkspaceId } from '@physalis/contracts';
import { agentSessions, docVersionAuthors, docVersions } from '@physalis/db';
import {
  collabStoreInput,
  createAgentActor,
  createCoreFixture,
  domainErrorOf,
  grantAgentSession,
  insertDocOperationRow,
  openTestDb,
  operationContent,
  TEST_SERIALIZER_VERSION,
  versionContent,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq } from 'drizzle-orm';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import type { CollabDocKey, CollabStore } from '../domain/collab.ts';
import { createCollabStore } from './collab-store.ts';
import { readSessionRevertInput, readSessionTextOperations, revertOperationsOf } from './session-text-versions.ts';

let testDb: TestDb;
let core: ApiCore;
let store: CollabStore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  core = createCore(testDb.db, { jobQueue: { enqueueInTransaction: () => Promise.resolve(null) } });
  store = createCollabStore(testDb.db);
});

afterAll(async () => {
  await store.close();
  await testDb.dispose();
});

const live = new Map<string, string>();
let sessionId: AgentSessionId;

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the sessions text');
  live.clear();
  sessionId = AgentSessionId.parse((await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId })).sessionId);
});

async function newDoc(contentMd = 'A.', withBaseline = true): Promise<CollabDocKey & { readonly ref: string }> {
  const { response } = await core.createDoc(fx.ctx, { title: 'Doc', location: { kind: 'space', id: fx.spaceId }, contentMd }, randomUUID());
  const doc = { workspaceId: WorkspaceId.parse(fx.workspaceId), docItemId: response.id, ref: response.ref };
  if (withBaseline) await store.storeBaseline({ ...doc, ...versionContent(contentMd), schemaVersion: 2, serializerVersion: TEST_SERIALIZER_VERSION });
  live.set(doc.docItemId, contentMd);
  return doc;
}

async function textOperation(doc: CollabDocKey, kind: 'append' | 'edit' = 'append', session: string | null = sessionId): Promise<DocOperationId> {
  const row = await insertDocOperationRow(testDb.db, {
    workspaceId: doc.workspaceId,
    docItemId: doc.docItemId,
    actorId: fx.agentActorId,
    sessionId: session,
    kind,
    ...(kind === 'edit' ? { contentMd: '', payload: { mode: 'replace_doc', contentMd: 'x' } } : {}),
  });
  return DocOperationId.parse(row.id);
}

async function applies(doc: CollabDocKey, operationId: DocOperationId, after: string): Promise<void> {
  const before = live.get(doc.docItemId) ?? '';
  await store.store(
    collabStoreInput({
      ...doc,
      state: new Uint8Array(randomBytes(16)),
      projectionMd: after,
      appliedOperationIds: [operationId],
      schemaVersion: 2,
      operationContents: [operationContent(operationId, before, after)],
    }),
  );
  live.set(doc.docItemId, after);
}

async function personTypes(doc: CollabDocKey, markdown: string): Promise<void> {
  await store.store(
    collabStoreInput({ ...doc, state: new Uint8Array(randomBytes(16)), projectionMd: markdown, appliedOperationIds: [], schemaVersion: 2, authors: [ActorId.parse(fx.actorId)] }),
  );
  live.set(doc.docItemId, markdown);
}

async function pruned(versionId: string): Promise<void> {
  await testDb.db.delete(docVersionAuthors).where(eq(docVersionAuthors.versionId, versionId));
  await testDb.db.delete(docVersions).where(eq(docVersions.id, versionId));
}

async function undoOperation(doc: CollabDocKey, payload: Record<string, unknown> = { sessionId }): Promise<DocOperationId> {
  const row = await insertDocOperationRow(testDb.db, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, actorId: fx.actorId, kind: 'undo', contentMd: '', payload });
  return DocOperationId.parse(row.id);
}

async function versionIds(doc: CollabDocKey): Promise<string[]> {
  const rows = await testDb.db
    .select({ id: docVersions.id })
    .from(docVersions)
    .where(and(eq(docVersions.workspaceId, doc.workspaceId), eq(docVersions.docItemId, doc.docItemId)))
    .orderBy(asc(docVersions.seq));
  return rows.map((row) => row.id);
}

const read = (doc: CollabDocKey, createdBefore: DocOperationId | null = null, session: AgentSessionId = sessionId) =>
  testDb.db.transaction((tx) => readSessionTextOperations(tx, { ...doc, sessionId: session, createdBefore }));

describe('[core:text-revert-store] the versions of the text of a session', () => {
  it('[core:text-revert-store] each applied operation comes with its version and the version below it, in creation order', async () => {
    const doc = await newDoc('A.');
    const first = await textOperation(doc);
    await applies(doc, first, 'A.\n\nB.');
    const second = await textOperation(doc, 'edit');
    await applies(doc, second, 'A2.\n\nB.');
    const [baseline, one, two] = await versionIds(doc);
    const operations = await read(doc);
    expect(operations.map((operation) => (operation.kind === 'versioned' ? [operation.operationId, operation.before?.versionId, operation.after.versionId] : operation.kind))).toEqual([
      [first, baseline, one],
      [second, one, two],
    ]);
    const [last] = operations.slice(-1);
    expect(last?.kind === 'versioned' ? last.after.digest.map((block) => block.markdown) : null).toEqual(['A2.', 'B.']);
    expect(last?.kind === 'versioned' ? [last.after.schemaVersion, last.after.contentHash.length] : null).toEqual([2, 64]);
  });

  it('[core:text-revert-store] an operation still in the queue is pending', async () => {
    const doc = await newDoc();
    const operation = await textOperation(doc);
    expect(await read(doc)).toEqual([{ kind: 'pending', operationId: operation }]);
  });

  it('[core:text-revert-store] an operation the collab failed, or applied without a change, is skipped', async () => {
    const doc = await newDoc('A.');
    const failed = await textOperation(doc);
    await store.failOperation({ ...doc, operationId: failed, code: 'text_not_found' });
    const unchanged = await textOperation(doc);
    await applies(doc, unchanged, 'A.');
    expect(await read(doc)).toEqual([
      { kind: 'skipped', operationId: failed },
      { kind: 'skipped', operationId: unchanged },
    ]);
  });

  it('[core:text-revert-store] only the operations of the session in this doc, and only appends and edits', async () => {
    const doc = await newDoc('A.');
    const other = await newDoc('Other.');
    const otherAgent = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: `Another ${randomUUID()}` });
    const otherSession = AgentSessionId.parse((await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: otherAgent.id })).sessionId);
    const mine = await textOperation(doc);
    await textOperation(doc, 'append', otherSession);
    await textOperation(doc, 'append', null);
    await textOperation(other);
    await insertDocOperationRow(testDb.db, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, actorId: fx.actorId, kind: 'undo', contentMd: '', payload: { sessionId } });
    expect((await read(doc)).map((operation) => operation.operationId)).toEqual([mine]);
    expect((await read(doc, null, otherSession)).map((operation) => operation.kind)).toEqual(['pending']);
  });

  it('[core:text-revert-store] with the bound of the undo operation, only the operations created before it', async () => {
    const doc = await newDoc();
    const before = await textOperation(doc);
    const undo = await insertDocOperationRow(testDb.db, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, actorId: fx.actorId, kind: 'undo', contentMd: '', payload: { sessionId } });
    await textOperation(doc);
    expect((await read(doc, DocOperationId.parse(undo.id))).map((operation) => operation.operationId)).toEqual([before]);
    expect(await read(doc)).toHaveLength(2);
  });

  it('[core:text-revert-store] with no version below the operation, "before" is null, and the plan input skips it', async () => {
    const doc = await newDoc('A.', false);
    const operation = await textOperation(doc);
    await applies(doc, operation, 'A.\n\nB.');
    const [read0] = await read(doc);
    expect(read0).toMatchObject({ kind: 'versioned', before: null });
    expect(revertOperationsOf(await read(doc))).toEqual([{ kind: 'skipped', operationId: operation }]);
  });

  it('[core:text-revert-store] the plan input: the newest version as the working doc (empty without versions) and the fingerprints of each side', async () => {
    const empty = await newDoc('A.', false);
    expect(await testDb.db.transaction((tx) => readSessionRevertInput(tx, { ...empty, sessionId, createdBefore: null }))).toEqual({ working: [], operations: [] });
    const doc = await newDoc('A.');
    const operation = await textOperation(doc);
    await applies(doc, operation, 'A.\n\nB.');
    const input = await testDb.db.transaction((tx) => readSessionRevertInput(tx, { ...doc, sessionId, createdBefore: null }));
    expect(input.working.map((block) => block.markdown)).toEqual(['A.', 'B.']);
    const [first] = input.operations;
    expect(first?.kind === 'versioned' ? [first.before?.length, first.after.length, first.source.digest.map((block) => block.markdown)] : null).toEqual([1, 2, ['A.']]);
  });

  it('[core:text-revert-store] the collab port reads the same operations, bound by the undo; a pending undo comes with its session, one out of shape as unsupported', async () => {
    const doc = await newDoc('A.');
    const operation = await textOperation(doc);
    await applies(doc, operation, 'A.\n\nB.');
    const undo = await insertDocOperationRow(testDb.db, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, actorId: fx.actorId, kind: 'undo', key: `undo:${sessionId}`, contentMd: '', payload: { sessionId } });
    const broken = await insertDocOperationRow(testDb.db, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, actorId: fx.actorId, kind: 'undo', contentMd: '', payload: { sessionId: 'x' } });
    expect(await store.readSessionTextVersions({ ...doc, sessionId, createdBefore: DocOperationId.parse(undo.id) })).toEqual(await read(doc, DocOperationId.parse(undo.id)));
    expect(await store.pendingOperations(doc)).toEqual([
      { id: undo.id, actorId: fx.actorId, kind: 'undo', payload: { sessionId } },
      { id: broken.id, kind: 'unsupported' },
    ]);
  });

  it('[core:text-revert-store] the version the collab writes for the undo says the session it undid, by the person', async () => {
    const doc = await newDoc('A.');
    const operation = await textOperation(doc);
    await applies(doc, operation, 'A.\n\nB.');
    const undo = await insertDocOperationRow(testDb.db, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, actorId: fx.actorId, kind: 'undo', key: `undo:${sessionId}`, contentMd: '', payload: { sessionId } });
    await applies(doc, DocOperationId.parse(undo.id), 'A.');
    const { items } = await core.listDocVersions(fx.ctx, doc.ref, {});
    expect(items[0]).toMatchObject({ via: 'undo', current: true, origin: { kind: 'session', sessionId } });
    expect(items[0]?.authors.map((author) => author.id)).toEqual([fx.actorId]);
    expect(items[1]?.origin).toMatchObject({ kind: 'session', sessionId });
  });

  it('[core:text-revert-store] the page of versions takes a limit, outside the cursor: a cursor of a page of 1 goes on with another limit', async () => {
    const doc = await newDoc('A.');
    for (const after of ['A.\n\nB.', 'A.\n\nB.\n\nC.', 'A.\n\nB.\n\nC.\n\nD.']) await applies(doc, await textOperation(doc), after);
    const first = await core.listDocVersions(fx.ctx, doc.ref, { limit: 1 });
    expect(first.items.map((version) => version.seq)).toEqual([4]);
    const rest = await core.listDocVersions(fx.ctx, doc.ref, { cursor: first.nextCursor ?? '', limit: 2 });
    expect(rest.items.map((version) => version.seq)).toEqual([3, 2]);
    expect(rest.nextCursor).not.toBeNull();
    expect((await core.listDocVersions(fx.ctx, doc.ref, {})).items).toHaveLength(4);
  });

  it('[core:text-revert-store] "before" is the newest version below, across a hole of seq left by the prune', async () => {
    const doc = await newDoc('A.');
    const first = await textOperation(doc);
    await applies(doc, first, 'A.\n\nB.');
    await personTypes(doc, 'A.\n\nB.\n\nFrom the person.');
    const second = await textOperation(doc);
    await applies(doc, second, 'A.\n\nB.\n\nFrom the person.\n\nC.');
    const [, one, editor, two] = await versionIds(doc);
    await pruned(editor ?? '');
    const operations = await read(doc);
    expect(operations.map((operation) => (operation.kind === 'versioned' ? [operation.before?.versionId, operation.after.versionId] : operation.kind))).toEqual([
      [expect.any(String), one],
      [one, two],
    ]);
  });

  it('[core:text-revert-store] an editor version between two operations is the "before" of the second', async () => {
    const doc = await newDoc('A.');
    const first = await textOperation(doc);
    await applies(doc, first, 'A.\n\nB.');
    await personTypes(doc, 'A.\n\nB.\n\nFrom the person.');
    const second = await textOperation(doc);
    await applies(doc, second, 'A.\n\nB.\n\nFrom the person.\n\nC.');
    const [, one, editor, two] = await versionIds(doc);
    const [, last] = await read(doc);
    expect(last?.kind === 'versioned' ? [last.before?.versionId, last.after.versionId, last.before?.digest.map((block) => block.markdown)] : null).toEqual([
      editor,
      two,
      ['A.', 'B.', 'From the person.'],
    ]);
    expect(one).not.toBe(editor);
  });

  it('[core:text-revert-store] an undo version whose payload is out of shape has no origin, and the page of versions still comes', async () => {
    const doc = await newDoc('A.');
    await applies(doc, await textOperation(doc), 'A.\n\nB.');
    await applies(doc, await undoOperation(doc, {}), 'A.');
    await applies(doc, await textOperation(doc), 'A.\n\nC.');
    await applies(doc, await undoOperation(doc, { sessionId: 'not a uuid' }), 'A.');
    const { items } = await core.listDocVersions(fx.ctx, doc.ref, {});
    expect(items.map((version) => [version.via, version.origin])).toEqual([
      ['undo', { kind: 'none' }],
      ['mcp', expect.objectContaining({ kind: 'session', sessionId })],
      ['undo', { kind: 'none' }],
      ['mcp', expect.objectContaining({ kind: 'session', sessionId })],
      ['baseline', { kind: 'none' }],
    ]);
  });

  it('[core:text-revert-store] the read of an undo version says the session it undid, by name', async () => {
    const doc = await newDoc('A.');
    await applies(doc, await textOperation(doc), 'A.\n\nB.');
    await applies(doc, await undoOperation(doc), 'A.');
    const { items } = await core.listDocVersions(fx.ctx, doc.ref, {});
    const read0 = await core.readDocVersion(fx.ctx, doc.ref, items[0]?.id ?? '', { compare: 'previous' });
    const [session] = await testDb.db.select({ name: agentSessions.name }).from(agentSessions).where(eq(agentSessions.id, sessionId));
    expect(read0.version).toMatchObject({ via: 'undo', origin: { kind: 'session', sessionId, sessionName: session?.name } });
    expect(read0.version.origin).toEqual(items[0]?.origin);
    expect(read0.contentMd).toBe('A.');
  });

  it('[core:text-revert-store] a pending undo moves the base of a restore (conflict revision); once applied, the restore goes in', async () => {
    const doc = await newDoc('A.');
    await applies(doc, await textOperation(doc), 'A.\n\nB.');
    const undo = await undoOperation(doc);
    const pending = await core.listDocVersions(fx.ctx, doc.ref, {});
    const baseline = pending.items.at(-1)?.id ?? '';
    expect(await domainErrorOf(core.restoreDocVersion(fx.ctx, doc.ref, baseline, { baseVersionId: pending.current ?? '' }, randomUUID()))).toEqual({ kind: 'conflict', reason: 'revision' });
    await applies(doc, undo, 'A.');
    const applied = await core.listDocVersions(fx.ctx, doc.ref, {});
    const sessionVersion = applied.items.find((version) => version.via === 'mcp')?.id ?? '';
    const { response } = await core.restoreDocVersion(fx.ctx, doc.ref, sessionVersion, { baseVersionId: applied.current ?? '' }, randomUUID());
    expect(await store.pendingOperations(doc)).toEqual([expect.objectContaining({ id: response.operationId, kind: 'restore' })]);
  });

  it('[core:text-revert-store] a pending undo of the person never lights the "Agent editing" notice', async () => {
    const doc = await newDoc('A.');
    await undoOperation(doc);
    expect(await store.pendingOperations(doc)).toEqual([expect.objectContaining({ kind: 'undo' })]);
    expect((await core.getDoc(fx.ctx, doc.ref)).agentEditors).toEqual([]);
  });
});
