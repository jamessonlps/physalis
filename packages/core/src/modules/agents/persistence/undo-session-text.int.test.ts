import { ActorId, DocLocation, WorkspaceId, type DocOperationId } from '@physalis/contracts';
import { activity, agentSessions, docOperations, docs, items } from '@physalis/db';
import {
  collabStoreInput,
  createAgentActor,
  createCoreFixture,
  domainErrorOf,
  endSession,
  grantAgentSession,
  holdLock,
  openTestDb,
  operationContent,
  TEST_SERIALIZER_VERSION,
  versionContent,
  waitFor,
  waitingSessions,
  type AgentGrant,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { and, asc, eq, sql } from 'drizzle-orm';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { createCore, openCore, type OpenedCore } from '../../../create-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import type { CollabDocKey, CollabStore } from '../../docs/domain/collab.ts';
import { createCollabStore } from '../../docs/persistence/collab-store.ts';
import { readPendingDocState } from '../../docs/persistence/docs-pending.ts';

let testDb: TestDb;
let opened: OpenedCore;
let core: Core;
let store: CollabStore;
let fx: CoreFixture;

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

const TRACE = '0af7651916cd43dd8448eb211c80319c';
const SCHEMA = 2;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb({ max: 20 });
  opened = openCore(testDb.connectionString, { max: 20 });
  core = opened.core;
  store = createCollabStore(testDb.db);
});

afterAll(async () => {
  await store.close();
  await opened.close();
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

const live = new Map<string, string>();

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Undo text workspace');
  live.clear();
});

type AgentCtx = AgentGrant['ctx'];
const key = () => randomUUID();

interface TestDoc extends CollabDocKey {
  readonly id: string;
  readonly ref: string;
}

async function personDoc(contentMd: string, title = 'Script'): Promise<TestDoc> {
  const { response } = await core.createDoc(fx.ctx, { title, location: DocLocation.parse({ kind: 'space', id: fx.spaceId }), contentMd }, key());
  const doc = { workspaceId: WorkspaceId.parse(fx.workspaceId), docItemId: response.id, id: response.id, ref: response.ref };
  await store.storeBaseline({ ...doc, ...versionContent(contentMd), schemaVersion: SCHEMA, serializerVersion: TEST_SERIALIZER_VERSION });
  live.set(doc.id, contentMd);
  return doc;
}

function current(doc: TestDoc): string {
  const markdown = live.get(doc.id);
  if (markdown === undefined) throw new Error('doc not opened');
  return markdown;
}

async function collabApplies(doc: TestDoc, after: string): Promise<DocOperationId> {
  const [pending] = await store.pendingOperations(doc);
  if (pending === undefined) throw new Error('no pending operation');
  await store.store(
    collabStoreInput({
      ...doc,
      state: new Uint8Array(randomBytes(16)),
      projectionMd: after,
      appliedOperationIds: [pending.id],
      schemaVersion: SCHEMA,
      operationContents: [operationContent(pending.id, current(doc), after)],
    }),
  );
  live.set(doc.id, after);
  return pending.id;
}

async function collabFails(doc: TestDoc): Promise<void> {
  const [pending] = await store.pendingOperations(doc);
  if (pending === undefined) throw new Error('no pending operation');
  await store.failOperation({ ...doc, operationId: pending.id, code: 'text_not_found' });
}

async function personTypes(doc: TestDoc, markdown: string): Promise<void> {
  await store.store(
    collabStoreInput({ ...doc, state: new Uint8Array(randomBytes(16)), projectionMd: markdown, appliedOperationIds: [], schemaVersion: SCHEMA, authors: [ActorId.parse(fx.actorId)] }),
  );
  live.set(doc.id, markdown);
}

async function agentSession(run: (agent: AgentCtx) => Promise<void>, end = true): Promise<string> {
  const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
  await run(grant.ctx);
  if (end) await endSession(core, fx.ctx, grant.sessionId);
  return grant.sessionId;
}

const append = (agent: AgentCtx, doc: TestDoc, contentMd: string) => core.appendToDoc(agent, doc.id, { contentMd }, key());
const replace = (agent: AgentCtx, doc: TestDoc, oldText: string, newText: string) => core.editDoc(agent, doc.id, { edits: [{ oldText, newText }] }, key());

function undo(sessionId: string, idempotencyKey: string = key()) {
  return core.undoAgentSession({ ...fx.ctx, traceId: TRACE }, sessionId, idempotencyKey);
}

const textRow = (doc: TestDoc, effect: 'restore' | 'preserve', reason: 'doc_text_by_session' | 'doc_text_changed_after', hunks: number) => ({
  docId: doc.id,
  ref: doc.ref,
  title: 'Script',
  effect,
  reason,
  detail: { kind: 'doc_text', hunks },
});

let projectionRevision = 1;
async function publishes(doc: TestDoc): Promise<void> {
  projectionRevision += 1;
  await store.publishProjection({ ...doc, revision: projectionRevision, projectionMd: current(doc), blocksJson: [], serializerVersion: TEST_SERIALIZER_VERSION });
}

async function effectiveMarkdown(doc: TestDoc): Promise<string> {
  return testDb.db.transaction(async (tx) => (await readPendingDocState(tx, doc.workspaceId, doc.docItemId)).effectiveMd);
}

async function undoOperations(doc: TestDoc) {
  return testDb.db
    .select({ id: docOperations.id, key: docOperations.key, actorId: docOperations.actorId, sessionId: docOperations.sessionId, payload: docOperations.payload, traceId: docOperations.traceId })
    .from(docOperations)
    .where(and(eq(docOperations.docItemId, doc.id), eq(docOperations.kind, 'undo')))
    .orderBy(asc(docOperations.createdAt));
}

async function undoEntries(itemId: string) {
  return testDb.db
    .select({ actorId: activity.actorId, sessionId: activity.sessionId, before: activity.before, after: activity.after, revision: activity.revision, compensated: activity.compensatedActivityId })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'undo_session'), eq(activity.itemId, itemId)))
    .orderBy(asc(activity.createdAt), asc(activity.id));
}

async function textWrites(sessionId: string, itemId: string) {
  return testDb.db
    .select({ id: activity.id })
    .from(activity)
    .where(and(eq(activity.sessionId, sessionId), eq(activity.itemId, itemId), sql`${activity.operation} in ('append_to_doc', 'edit_doc')`))
    .orderBy(asc(activity.createdAt), asc(activity.id));
}

async function docState(id: string) {
  const [row] = await testDb.db
    .select({ archivedAt: items.archivedAt, deletedAt: items.deletedAt, spaceId: docs.spaceId, listId: docs.listId })
    .from(items)
    .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .where(eq(items.id, id));
  return { archived: row?.archivedAt !== null, deleted: row?.deletedAt !== null, spaceId: row?.spaceId ?? null, listId: row?.listId ?? null };
}

async function allUndoEntries() {
  return testDb.db
    .select({ id: activity.id })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'undo_session')));
}

async function otherAgent(): Promise<AgentGrant> {
  return grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: (await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: `Agent ${randomUUID()}` })).id });
}

async function pendingKinds(doc: TestDoc): Promise<string[]> {
  return (await store.pendingOperations(doc)).map((operation) => operation.kind);
}

const holdDoc = (doc: TestDoc) => holdLock(testDb.db, (tx) => tx.select({ id: items.id }).from(items).where(eq(items.id, doc.id)).for('update'));
const holdSession = (sessionId: string) =>
  holdLock(testDb.db, (tx) => tx.select({ id: agentSessions.id }).from(agentSessions).where(eq(agentSessions.id, sessionId)).for('update'));

async function waitForWaiting(total: number, description: string): Promise<void> {
  await waitFor(
    async () =>
      (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) + (await waitingSessions(testDb.pool, 'advisory')) === total,
    { timeoutMs: 10_000, description },
  );
}

async function outcomeOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return 'approved';
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
}

describe('[core:text-revert-preview] the preview of the text a session wrote', () => {
  it('[core:text-revert-preview] the appended text goes back, and the preview writes nothing', async () => {
    const doc = await personDoc('A.\n\nB.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'From the session.');
    });
    await collabApplies(doc, 'A.\n\nB.\n\nFrom the session.');
    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);
    expect(preview.docs).toEqual([textRow(doc, 'restore', 'doc_text_by_session', 1)]);
    expect(await undoOperations(doc)).toEqual([]);
    expect(await undoEntries(doc.id)).toEqual([]);
  });

  it('[core:text-revert-preview] a passage the person changed after the session stays, and the others go back', async () => {
    const doc = await personDoc('A.\n\nX.\n\nB.\n\nY.\n\nC.');
    const sessionId = await agentSession(async (agent) => {
      await replace(agent, doc, 'A.', 'A1.');
    });
    await collabApplies(doc, 'A1.\n\nX.\n\nB.\n\nY.\n\nC.');
    const second = await agentSession(async (agent) => {
      await replace(agent, doc, 'C.', 'C1.');
    });
    await collabApplies(doc, 'A1.\n\nX.\n\nB.\n\nY.\n\nC1.');
    await personTypes(doc, 'A1.\n\nX.\n\nB.\n\nY.\n\nC1 of the person.');
    expect((await core.previewUndoAgentSession(fx.ctx, sessionId)).docs).toEqual([textRow(doc, 'restore', 'doc_text_by_session', 1)]);
    expect((await core.previewUndoAgentSession(fx.ctx, second)).docs).toEqual([textRow(doc, 'preserve', 'doc_text_changed_after', 1)]);
  });

  it('[core:text-revert-preview] two passages of the same session, one changed afterwards: a restore row and a preserve row', async () => {
    const doc = await personDoc('A.\n\nX.\n\nB.\n\nY.\n\nC.');
    const sessionId = await agentSession(async (agent) => {
      await replace(agent, doc, 'A.', 'A1.');
      await replace(agent, doc, 'C.', 'C1.');
    });
    await collabApplies(doc, 'A1.\n\nX.\n\nB.\n\nY.\n\nC.');
    await collabApplies(doc, 'A1.\n\nX.\n\nB.\n\nY.\n\nC1.');
    await personTypes(doc, 'A1.\n\nX.\n\nB.\n\nY.\n\nAnother C.');
    expect((await core.previewUndoAgentSession(fx.ctx, sessionId)).docs).toEqual([
      textRow(doc, 'restore', 'doc_text_by_session', 1),
      textRow(doc, 'preserve', 'doc_text_changed_after', 1),
    ]);
  });

  it('[core:text-revert-preview] an operation still in the queue counts as a passage that goes back', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'One.');
      await append(agent, doc, 'Two.');
    });
    await collabApplies(doc, 'A.\n\nOne.');
    expect((await core.previewUndoAgentSession(fx.ctx, sessionId)).docs).toEqual([textRow(doc, 'restore', 'doc_text_by_session', 2)]);
  });

  it('[core:text-revert-preview] a text that never got a version (failed in the collab) stays, with doc_text_kept', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'Failed.');
    });
    await collabFails(doc);
    expect((await core.previewUndoAgentSession(fx.ctx, sessionId)).docs).toEqual([{ docId: doc.id, ref: doc.ref, title: 'Script', effect: 'preserve', reason: 'doc_text_kept' }]);
  });

  it('[core:text-revert-preview] the doc the person archived after the session stays, with changed_after_session and no text row', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
    });
    await collabApplies(doc, 'A.\n\nB.');
    await core.archiveDoc(fx.ctx, doc.ref, key());
    expect((await core.previewUndoAgentSession(fx.ctx, sessionId)).docs).toEqual([{ docId: doc.id, ref: doc.ref, title: 'Script', effect: 'preserve', reason: 'changed_after_session' }]);
  });

  it('[core:text-revert-preview] the doc the session edited and archived comes back from "Archived", then its text goes back', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
      await collabApplies(doc, 'A.\n\nB.');
      await core.agentArchiveDoc(agent, doc.ref, key());
    });
    expect((await core.previewUndoAgentSession(fx.ctx, sessionId)).docs).toEqual([
      { docId: doc.id, ref: doc.ref, title: 'Script', effect: 'restore', reason: 'archived_by_session' },
      textRow(doc, 'restore', 'doc_text_by_session', 1),
    ]);
  });

  it('[core:text-revert-preview] the preview of a period still open already shows the text that goes back; applying it queues the undo', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
    }, false);
    await collabApplies(doc, 'A.\n\nB.');
    expect((await core.previewUndoAgentSession(fx.ctx, sessionId)).docs).toEqual([textRow(doc, 'restore', 'doc_text_by_session', 1)]);
    expect(await outcomeOf(undo(sessionId))).toBe('approved');
    expect(await undoOperations(doc)).toHaveLength(1);
  });

  it('[core:text-revert-preview] two sessions in the same doc: each preview counts only the passages of its own session', async () => {
    const doc = await personDoc('A.\n\nX.\n\nB.\n\nY.\n\nC.');
    const first = await agentSession(async (agent) => {
      await replace(agent, doc, 'B.', 'B1.');
    });
    await collabApplies(doc, 'A.\n\nX.\n\nB1.\n\nY.\n\nC.');
    const second = await agentSession(async (agent) => {
      await replace(agent, doc, 'A.', 'A2.');
      await replace(agent, doc, 'C.', 'C2.');
    });
    await collabApplies(doc, 'A2.\n\nX.\n\nB1.\n\nY.\n\nC.');
    await collabApplies(doc, 'A2.\n\nX.\n\nB1.\n\nY.\n\nC2.');
    expect((await core.previewUndoAgentSession(fx.ctx, first)).docs).toEqual([textRow(doc, 'restore', 'doc_text_by_session', 1)]);
    expect((await core.previewUndoAgentSession(fx.ctx, second)).docs).toEqual([textRow(doc, 'restore', 'doc_text_by_session', 2)]);
  });

  it('[core:text-revert-preview] the person restored a version after the session: the passages the restore changed count as preserve', async () => {
    const doc = await personDoc('A.\n\nX.\n\nB.');
    const sessionId = await agentSession(async (agent) => {
      await replace(agent, doc, 'A.', 'A1.');
      await replace(agent, doc, 'B.', 'B1.');
    });
    await collabApplies(doc, 'A1.\n\nX.\n\nB.');
    await collabApplies(doc, 'A1.\n\nX.\n\nB1.');
    const { items: versions, current: latest } = await core.listDocVersions(fx.ctx, doc.ref, {});
    const afterFirst = versions[1]?.id ?? '';
    await core.restoreDocVersion(fx.ctx, doc.ref, afterFirst, { baseVersionId: latest ?? '' }, key());
    await collabApplies(doc, 'A1.\n\nX.\n\nB.');
    expect((await core.previewUndoAgentSession(fx.ctx, sessionId)).docs).toEqual([
      textRow(doc, 'restore', 'doc_text_by_session', 1),
      textRow(doc, 'preserve', 'doc_text_changed_after', 1),
    ]);
  });

  it('[core:text-revert-preview] the response of the undo is the preview', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
    });
    await collabApplies(doc, 'A.\n\nB.');
    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);
    expect((await undo(sessionId)).response).toEqual(preview);
  });
});

describe('[core:text-revert-apply] the application of the undo of the text', () => {
  it('[core:text-revert-apply] queues one undo operation of the person for the doc, with the session in the payload', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
      await append(agent, doc, 'C.');
    });
    await collabApplies(doc, 'A.\n\nB.');
    await collabApplies(doc, 'A.\n\nB.\n\nC.');
    await undo(sessionId);
    expect(await undoOperations(doc)).toEqual([expect.objectContaining({ key: `undo:${sessionId}`, actorId: fx.actorId, sessionId: null, payload: { sessionId }, traceId: TRACE })]);
    const [pending] = await store.pendingOperations(doc);
    expect(pending).toMatchObject({ kind: 'undo', actorId: fx.actorId, payload: { sessionId } });
  });

  it('[core:text-revert-apply] one compensation per text write of the session, pointing at the undo operation, without revision', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
      await replace(agent, doc, 'A.', 'A2.');
    });
    const first = await collabApplies(doc, 'A.\n\nB.');
    const second = await collabApplies(doc, 'A2.\n\nB.');
    await undo(sessionId);
    const [operation] = await undoOperations(doc);
    const writes = await textWrites(sessionId, doc.id);
    expect(await undoEntries(doc.id)).toEqual([
      { actorId: fx.actorId, sessionId: null, before: { operationId: first }, after: { operationId: operation?.id }, revision: null, compensated: writes[0]?.id },
      { actorId: fx.actorId, sessionId: null, before: { operationId: second }, after: { operationId: operation?.id }, revision: null, compensated: writes[1]?.id },
    ]);
  });

  it('[core:text-revert-apply] the undo does not change the doc row: the text changes only when the collab applies it', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
    });
    await collabApplies(doc, 'A.\n\nB.');
    const [before] = await testDb.db.select({ revision: items.revision, updatedAt: items.updatedAt }).from(items).where(eq(items.id, doc.id));
    await undo(sessionId);
    const [after] = await testDb.db.select({ revision: items.revision, updatedAt: items.updatedAt }).from(items).where(eq(items.id, doc.id));
    expect(after).toEqual(before);
    const page = await core.listDocVersions(fx.ctx, doc.ref, {});
    expect(page.items.map((version) => version.via)).toEqual(['mcp', 'baseline']);
    expect((await core.getDoc(fx.ctx, doc.id)).contentMd).toBe('A.');
  });

  it('[core:text-revert-apply] the same key replays; another key finds the text undone, counts it and queues nothing', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
    });
    await collabApplies(doc, 'A.\n\nB.');
    const idempotencyKey = key();
    const first = await undo(sessionId, idempotencyKey);
    expect(await undo(sessionId, idempotencyKey)).toEqual({ response: first.response, replayed: true });
    const other = await undo(sessionId);
    expect(other.response.docs).toEqual([]);
    expect(other.response.alreadyUndone).toBe(1);
    expect(await undoOperations(doc)).toHaveLength(1);
    expect(await undoEntries(doc.id)).toHaveLength(1);
  });

  it('[core:text-revert-apply] when the collab applies the undo, the version says the session it undid, by the person', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
    });
    await collabApplies(doc, 'A.\n\nB.');
    await undo(sessionId);
    const undoId = await collabApplies(doc, 'A.');
    const page = await core.listDocVersions(fx.ctx, doc.ref, {});
    const [newest] = page.items;
    expect(newest).toMatchObject({ via: 'undo', current: true, summary: { added: 0, removed: 1, changed: 0 } });
    expect(newest?.origin).toMatchObject({ kind: 'session', sessionId });
    expect(newest?.authors.map((author) => author.id)).toEqual([fx.actorId]);
    const read = await core.readDocVersion(fx.ctx, doc.ref, newest?.id ?? '', { compare: 'previous' });
    expect(read.contentMd).toBe('A.');
    expect((await store.pendingOperations(doc)).map((operation) => operation.id)).not.toContain(undoId);
  });

  it('[core:text-revert-apply] only passages that stay: the undo is still queued and compensates, and the collab finds nothing to bring back', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
    });
    await collabApplies(doc, 'A.\n\nB.');
    await personTypes(doc, 'A.\n\nB changed.');
    const { response } = await undo(sessionId);
    expect(response.docs).toEqual([textRow(doc, 'preserve', 'doc_text_changed_after', 1)]);
    expect(await undoOperations(doc)).toHaveLength(1);
    expect(await undoEntries(doc.id)).toHaveLength(1);
  });

  it('[core:text-revert-apply] a passage that goes back and another that stays: one undo operation, with one compensation per write', async () => {
    const doc = await personDoc('A.\n\nX.\n\nB.\n\nY.\n\nC.');
    const sessionId = await agentSession(async (agent) => {
      await replace(agent, doc, 'A.', 'A1.');
      await replace(agent, doc, 'C.', 'C1.');
    });
    await collabApplies(doc, 'A1.\n\nX.\n\nB.\n\nY.\n\nC.');
    await collabApplies(doc, 'A1.\n\nX.\n\nB.\n\nY.\n\nC1.');
    await personTypes(doc, 'A1.\n\nX.\n\nB.\n\nY.\n\nAnother C.');
    const { response } = await undo(sessionId);
    expect(response.docs).toEqual([textRow(doc, 'restore', 'doc_text_by_session', 1), textRow(doc, 'preserve', 'doc_text_changed_after', 1)]);
    expect(await undoOperations(doc)).toHaveLength(1);
    expect(await undoEntries(doc.id)).toHaveLength(2);
  });

  it('[core:text-revert-apply] a core without the doc-ops queue fails the undo with text to bring back, and writes nothing, not even the lifecycle', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
      await collabApplies(doc, 'A.\n\nB.');
      await core.agentArchiveDoc(agent, doc.ref, key());
    });
    const withoutQueue = createCore(testDb.db);
    const failure: unknown = await withoutQueue.undoAgentSession({ ...fx.ctx, traceId: TRACE }, sessionId, key()).catch((error: unknown) => error);
    expect(failure).toMatchObject({ name: 'PersistenceError', code: undefined, message: 'persistence failure' });
    expect(await undoOperations(doc)).toEqual([]);
    expect(await undoEntries(doc.id)).toEqual([]);
    expect(await docState(doc.id)).toMatchObject({ archived: true, deleted: false });
  });

  it('[core:text-revert-apply] a core without the doc-ops queue undoes a session with no doc text to bring back, as before', async () => {
    const doc = await personDoc('A.');
    let taskId = '';
    const sessionId = await agentSession(async (agent) => {
      taskId = (await core.createTask(agent, { listId: fx.listId, title: 'From the session' }, key())).response.id;
      await append(agent, doc, 'Failed.');
    });
    await collabFails(doc);
    const withoutQueue = createCore(testDb.db);
    const { response } = await withoutQueue.undoAgentSession({ ...fx.ctx, traceId: TRACE }, sessionId, key());
    expect(response.items.map((item) => [item.itemId, item.effect])).toEqual([[taskId, 'archive']]);
    expect(response.docs.map((row) => [row.docId, row.reason])).toEqual([[doc.id, 'doc_text_kept']]);
    expect(await undoOperations(doc)).toEqual([]);
  });

  it('[core:text-revert-apply] a queue that refuses the job undoes everything: the lifecycle, the other compensations and the text', async () => {
    const doc = await personDoc('A.');
    let taskId = '';
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
      await collabApplies(doc, 'A.\n\nB.');
      await core.agentArchiveDoc(agent, doc.ref, key());
      taskId = (await core.createTask(agent, { listId: fx.listId, title: 'From the session' }, key())).response.id;
    });
    const refusing = createCore(testDb.db, { jobQueue: { enqueueInTransaction: () => Promise.reject(new Error('the queue refused the job')) } });
    const idempotencyKey = key();
    await expect(refusing.undoAgentSession({ ...fx.ctx, traceId: TRACE }, sessionId, idempotencyKey)).rejects.toThrow();
    expect(await allUndoEntries()).toEqual([]);
    expect(await undoOperations(doc)).toEqual([]);
    expect(await docState(doc.id)).toMatchObject({ archived: true, deleted: false });
    const [task] = await testDb.db.select({ archivedAt: items.archivedAt }).from(items).where(eq(items.id, taskId));
    expect(task?.archivedAt).toBeNull();
    const { response } = await undo(sessionId, idempotencyKey);
    expect(response.docs.map((row) => row.reason)).toEqual(['archived_by_session', 'doc_text_by_session']);
    expect(await undoOperations(doc)).toHaveLength(1);
  });

  it('[core:text-revert-apply] the doc deleted for good is only its ref (doc_gone): no undo operation, no compensation', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
    });
    await collabApplies(doc, 'A.\n\nB.');
    await core.deleteDoc(fx.ctx, doc.id, key());
    await core.purgeTrashedDoc(fx.ctx, doc.id, key());
    const { response } = await undo(sessionId);
    expect(response.docs).toEqual([{ docId: null, ref: doc.ref, title: doc.ref, effect: 'preserve', reason: 'doc_gone' }]);
    expect(await undoOperations(doc)).toEqual([]);
    expect(await allUndoEntries()).toEqual([]);
  });

  it('[core:text-revert-apply] the doc the person sent to the "Trash" after the session stays there (deleted_after_session), with no undo operation', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
    });
    await collabApplies(doc, 'A.\n\nB.');
    await core.deleteDoc(fx.ctx, doc.id, key());
    const { response } = await undo(sessionId);
    expect(response.docs).toEqual([{ docId: doc.id, ref: doc.ref, title: 'Script', effect: 'preserve', reason: 'deleted_after_session' }]);
    expect(await undoOperations(doc)).toEqual([]);
    expect(await undoEntries(doc.id)).toEqual([]);
    expect(await docState(doc.id)).toMatchObject({ deleted: true });
  });

  it('[core:text-revert-apply] the doc the session archived and edited comes back active, and the undo operation is queued after, in the same transaction', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
      await collabApplies(doc, 'A.\n\nB.');
      await core.agentArchiveDoc(agent, doc.ref, key());
    });
    const { response } = await undo(sessionId);
    expect(response.docs.map((row) => [row.effect, row.reason])).toEqual([
      ['restore', 'archived_by_session'],
      ['restore', 'doc_text_by_session'],
    ]);
    expect(await docState(doc.id)).toMatchObject({ archived: false, deleted: false });
    const entries = await undoEntries(doc.id);
    const [operation] = await undoOperations(doc);
    expect(entries).toHaveLength(2);
    expect(entries[1]?.after).toEqual({ operationId: operation?.id });
    expect(await pendingKinds(doc)).toEqual(['undo']);
  });

  it('[core:text-revert-apply] an old doc moved into a list the session created and edited there: it moves back, the list is archived and the text goes back', async () => {
    const doc = await personDoc('A.');
    let listId = '';
    const sessionId = await agentSession(async (agent) => {
      listId = (await core.createList(agent, { spaceId: fx.spaceId, name: 'New' }, key())).response.id;
      await core.agentMoveDoc(agent, doc.id, { location: { kind: 'list', id: listId } }, key());
      await append(agent, doc, 'B.');
    });
    await collabApplies(doc, 'A.\n\nB.');
    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);
    const { response } = await undo(sessionId);
    expect(response).toEqual(preview);
    expect(response.docs).toEqual([textRow(doc, 'restore', 'doc_text_by_session', 1)]);
    expect(response.moves.map((move) => move.effect)).toEqual(['restore']);
    expect(response.containers).toEqual([{ kind: 'list', id: listId, name: 'New', effect: 'archive', reason: 'created_by_session' }]);
    expect(await docState(doc.id)).toMatchObject({ archived: false, spaceId: fx.spaceId, listId: null });
    expect(await undoOperations(doc)).toHaveLength(1);
  });

  it('[core:text-revert-apply] the span gets no new attribute nor text: the text preserve row adds to undo.doc_preserve_count', async () => {
    const secret = 'Confidential paragraph Vega';
    const doc = await personDoc(`A.\n\n${secret}\n\nB.\n\nY.\n\nC.`);
    const sessionId = await agentSession(async (agent) => {
      await replace(agent, doc, 'A.', 'A1.');
      await replace(agent, doc, 'C.', 'C1.');
    });
    await collabApplies(doc, `A1.\n\n${secret}\n\nB.\n\nY.\n\nC.`);
    await collabApplies(doc, `A1.\n\n${secret}\n\nB.\n\nY.\n\nC1.`);
    await personTypes(doc, `A1.\n\n${secret}\n\nB.\n\nY.\n\nAnother C.`);
    exporter.reset();
    const { response } = await undo(sessionId);
    expect(response.docs.map((row) => row.reason)).toEqual(['doc_text_by_session', 'doc_text_changed_after']);
    const spans = exporter.getFinishedSpans().filter((span) => span.name === 'session.undo');
    expect(spans.map((span) => span.attributes)).toEqual([
      {
        workspace_id: fx.workspaceId,
        session_id: sessionId,
        feature: 'agents',
        'undo.archive_count': 0,
        'undo.restore_count': 0,
        'undo.preserve_count': 0,
        'undo.conflict_count': 0,
        'undo.comment_delete_count': 0,
        'undo.container_archive_count': 0,
        'undo.container_preserve_count': 0,
        'undo.doc_archive_count': 0,
        'undo.doc_preserve_count': 1,
      },
    ]);
    for (const span of exporter.getFinishedSpans()) {
      expect(JSON.stringify({ attributes: span.attributes, events: span.events, status: span.status })).not.toContain(secret);
    }
  });

  it('[core:text-revert-apply] the pre-flight of the agent writes projects a pending undo after the session\'s own pending writes, and only when something goes back', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
      await append(agent, doc, 'C.');
    });
    await collabApplies(doc, 'A.\n\nB.');
    await publishes(doc);
    await undo(sessionId);
    expect(await effectiveMarkdown(doc)).toBe('A.');
    const kept = await personDoc('A.');
    const keptSession = await agentSession(async (agent) => {
      await append(agent, kept, 'B.');
    });
    await collabApplies(kept, 'A.\n\nB.');
    await personTypes(kept, 'A.\n\nB changed.');
    await publishes(kept);
    await undo(keptSession);
    expect(await effectiveMarkdown(kept)).toBe('A.\n\nB changed.');
  });

  it('[core:text-revert-apply] the pre-flight does not project a pending undo that comes after a pending write of another origin', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
    });
    await collabApplies(doc, 'A.\n\nB.');
    await publishes(doc);
    const other = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: (await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: `Agent ${randomUUID()}` })).id });
    await append(other.ctx, doc, 'Z.');
    await undo(sessionId);
    expect(await effectiveMarkdown(doc)).toBe('A.\n\nB.\n\nZ.');
  });

  it('[core:text-revert-apply] the text kept with no version queues nothing and compensates nothing', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
    });
    await collabFails(doc);
    const { response } = await undo(sessionId);
    expect(response.docs.map((row) => row.reason)).toEqual(['doc_text_kept']);
    expect(await undoOperations(doc)).toEqual([]);
    expect(await undoEntries(doc.id)).toEqual([]);
  });

  it('[core:text-revert-apply] two docs: one undo operation for each', async () => {
    const one = await personDoc('A.', 'One');
    const two = await personDoc('B.', 'Two');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, one, 'One more.');
      await append(agent, two, 'More two.');
    });
    await collabApplies(one, 'A.\n\nOne more.');
    await collabApplies(two, 'B.\n\nMore two.');
    const { response } = await undo(sessionId);
    expect(response.docs.map((row) => [row.ref, row.reason])).toEqual([
      [one.ref, 'doc_text_by_session'],
      [two.ref, 'doc_text_by_session'],
    ]);
    expect(await undoOperations(one)).toHaveLength(1);
    expect(await undoOperations(two)).toHaveLength(1);
  });

  it('[core:text-revert-apply] while the undo is pending, the person cannot restore a version of the doc', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
    });
    await collabApplies(doc, 'A.\n\nB.');
    await undo(sessionId);
    const { items: versions, current: latest } = await core.listDocVersions(fx.ctx, doc.ref, {});
    const baseline = versions.at(-1)?.id ?? '';
    expect(await domainErrorOf(core.restoreDocVersion(fx.ctx, doc.ref, baseline, { baseVersionId: latest ?? '' }, key()))).toMatchObject({ kind: 'conflict' });
  });

  it('[core:text-revert-apply] while the undo is pending, an agent edit against the text it brings back is accepted', async () => {
    const doc = await personDoc('A.\n\nOld.\n\nC.');
    const sessionId = await agentSession(async (agent) => {
      await replace(agent, doc, 'Old.', 'New.');
    });
    await collabApplies(doc, 'A.\n\nNew.\n\nC.');
    await undo(sessionId);
    const other = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: (await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: `Agent ${randomUUID()}` })).id });
    const { response } = await replace(other.ctx, doc, 'Old.', 'Revised.');
    expect(response).toMatchObject({ ref: doc.ref, status: 'queued' });
  });

  it('[core:text-revert-apply] with the doc created by the session and the text of an old doc, the created one is archived and the old text goes back', async () => {
    const old = await personDoc('A.');
    let createdId = '';
    const sessionId = await agentSession(async (agent) => {
      await append(agent, old, 'B.');
      createdId = (await core.createAgentDoc(agent, { title: 'New', location: DocLocation.parse({ kind: 'space', id: fx.spaceId }), contentMd: 'Text.' }, key())).response.id;
    });
    await collabApplies(old, 'A.\n\nB.');
    const { response } = await undo(sessionId);
    expect(response.docs.map((row) => [row.docId, row.effect, row.reason])).toEqual([
      [old.id, 'restore', 'doc_text_by_session'],
      [createdId, 'archive', 'created_by_session'],
    ]);
    const [created] = await testDb.db.select({ archivedAt: items.archivedAt }).from(items).where(eq(items.id, createdId));
    expect(created?.archivedAt).not.toBeNull();
    expect(await undoOperations(old)).toHaveLength(1);
  });
});

describe('[core:text-revert-concurrency] the undo of the text against simultaneous writes', () => {
  it('[core:text-revert-concurrency] two undos of the same session with different keys, held on the session: one undo operation and one compensation per write', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
      await append(agent, doc, 'C.');
    });
    await collabApplies(doc, 'A.\n\nB.');
    await collabApplies(doc, 'A.\n\nB.\n\nC.');
    const held = await holdSession(sessionId);
    const first = undo(sessionId);
    await waitForWaiting(1, 'the first undo waiting for the session lock');
    const second = undo(sessionId);
    await waitForWaiting(2, 'the second undo waiting behind the first');
    await held.release();
    const [applied, repeated] = await Promise.all([first, second]);
    expect(applied.response.docs).toEqual([textRow(doc, 'restore', 'doc_text_by_session', 2)]);
    expect(repeated.response).toMatchObject({ docs: [], alreadyUndone: 1 });
    expect(await undoOperations(doc)).toHaveLength(1);
    expect((await undoEntries(doc.id)).map((entry) => entry.compensated)).toEqual((await textWrites(sessionId, doc.id)).map((write) => write.id));
  });

  it('[core:text-revert-concurrency] the undo takes the doc first, then an edit_doc of another session: both enter, the undo before, and it reads only its session', async () => {
    const doc = await personDoc('A.\n\nX.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
    });
    await collabApplies(doc, 'A.\n\nX.\n\nB.');
    const other = await otherAgent();
    const held = await holdDoc(doc);
    const undoing = undo(sessionId);
    await waitForWaiting(1, 'the undo waiting for the doc lock');
    const editing = replace(other.ctx, doc, 'X.', 'X from another session.');
    await waitForWaiting(2, 'the edit_doc waiting behind the undo');
    await held.release();
    expect((await undoing).response.docs).toEqual([textRow(doc, 'restore', 'doc_text_by_session', 1)]);
    expect((await editing).response).toMatchObject({ status: 'queued' });
    expect(await pendingKinds(doc)).toEqual(['undo', 'edit']);
  });

  it('[core:text-revert-concurrency] an edit_doc of another session takes the doc first, then the undo: both enter, the edit before, and the undo reads only its session', async () => {
    const doc = await personDoc('A.\n\nX.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
    });
    await collabApplies(doc, 'A.\n\nX.\n\nB.');
    const other = await otherAgent();
    const held = await holdDoc(doc);
    const editing = replace(other.ctx, doc, 'X.', 'X from another session.');
    await waitForWaiting(1, 'the edit_doc waiting for the doc lock');
    const undoing = undo(sessionId);
    await waitForWaiting(2, 'the undo waiting behind the edit_doc');
    await held.release();
    expect((await editing).response).toMatchObject({ status: 'queued' });
    expect((await undoing).response.docs).toEqual([textRow(doc, 'restore', 'doc_text_by_session', 1)]);
    expect(await pendingKinds(doc)).toEqual(['edit', 'undo']);
  });

  it('[core:text-revert-concurrency] the undo takes the doc first, then the person\'s restore: the restore is refused with conflict revision', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
    });
    await collabApplies(doc, 'A.\n\nB.');
    const { items: versions, current: latest } = await core.listDocVersions(fx.ctx, doc.ref, {});
    const baseline = versions.at(-1)?.id ?? '';
    const held = await holdDoc(doc);
    const undoing = undo(sessionId);
    await waitForWaiting(1, 'the undo waiting for the doc lock');
    const restoring = outcomeOf(core.restoreDocVersion(fx.ctx, doc.ref, baseline, { baseVersionId: latest ?? '' }, key()));
    await waitForWaiting(2, 'the restore waiting behind the undo');
    await held.release();
    expect((await undoing).response.docs).toEqual([textRow(doc, 'restore', 'doc_text_by_session', 1)]);
    expect(await restoring).toEqual({ kind: 'conflict', reason: 'revision' });
    expect(await pendingKinds(doc)).toEqual(['undo']);
  });

  it('[core:text-revert-concurrency] the person\'s restore takes the doc first, then the undo: both enter, the restore before the undo', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
    });
    await collabApplies(doc, 'A.\n\nB.');
    const { items: versions, current: latest } = await core.listDocVersions(fx.ctx, doc.ref, {});
    const baseline = versions.at(-1)?.id ?? '';
    const held = await holdDoc(doc);
    const restoring = outcomeOf(core.restoreDocVersion(fx.ctx, doc.ref, baseline, { baseVersionId: latest ?? '' }, key()));
    await waitForWaiting(1, 'the restore waiting for the doc lock');
    const undoing = undo(sessionId);
    await waitForWaiting(2, 'the undo waiting behind the restore');
    await held.release();
    expect(await restoring).toBe('approved');
    expect((await undoing).response.docs).toEqual([textRow(doc, 'restore', 'doc_text_by_session', 1)]);
    expect(await pendingKinds(doc)).toEqual(['restore', 'undo']);
  });

  it('[core:text-revert-concurrency] a version the collab writes while the undo runs: the undo is queued and the text undone, the collab replans over the live doc', async () => {
    const doc = await personDoc('A.');
    const sessionId = await agentSession(async (agent) => {
      await append(agent, doc, 'B.');
    });
    await collabApplies(doc, 'A.\n\nB.');
    await Promise.all([undo(sessionId), personTypes(doc, 'Beginning.\n\nA.\n\nB.')]);
    expect(await undoOperations(doc)).toHaveLength(1);
    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);
    expect(preview.docs).toEqual([]);
    expect(preview.alreadyUndone).toBe(1);
  });
});
