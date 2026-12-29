import { ActorId, DOC_VERSION_PAGE_SIZE, DocOperationId, WorkspaceId } from '@physalis/contracts';
import { activity, actors, docOperations, docVersions, items } from '@physalis/db';
import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import {
  collabStoreInput,
  createAgentActor,
  createChatConversation,
  createCoreFixture,
  createSpace,
  createUserActor,
  domainErrorOf,
  grantAgentSession,
  holdLock,
  insertChatMessage,
  insertDocOperationRow,
  openTestDb,
  operationContent,
  TEST_SERIALIZER_VERSION,
  versionContent,
  waitFor,
  waitingSessions,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { and, asc, eq, sql, type SQL } from 'drizzle-orm';
import { randomBytes, randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { createJobQueue, QUEUE_SCHEMA } from '../../../queue/index.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';
import type { CollabDocKey, CollabOperationContent, CollabStore } from '../domain/collab.ts';
import { createCollabStore } from './collab-store.ts';
import { pruneDoc, pruneDocVersions, workspacesWithPrunableDocVersions } from './doc-version-prune.ts';
import { readPendingDocState } from './docs-pending.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let boss: PgBoss;
let core: ApiCore;
let store: CollabStore;
let fx: CoreFixture;
let sessionId: string | undefined;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb({ max: 20 });
  boss = new PgBoss({ connectionString: testDb.connectionString, schema: QUEUE_SCHEMA, migrate: false, supervise: false, schedule: false, registerInstance: false, max: 3 });
  boss.on('error', () => undefined);
  await boss.start();
  core = createCore(testDb.db, { jobQueue: createJobQueue(boss), indexDebounceSeconds: 0 });
  store = createCollabStore(testDb.db);
});

afterAll(async () => {
  await store.close();
  await boss.stop({ graceful: false, close: true });
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the history');
  sessionId = undefined;
});

const CURRENT = 2;
const key = () => randomUUID();

async function newDoc(contentMd = 'A.', fixture: CoreFixture = fx): Promise<CollabDocKey & { ref: string }> {
  const { response } = await core.createDoc(fixture.ctx, { title: 'Doc with history', location: { kind: 'space', id: fixture.spaceId }, contentMd }, key());
  await store.storeBaseline({ workspaceId: WorkspaceId.parse(fixture.workspaceId), docItemId: response.id, ...versionContent(contentMd), schemaVersion: CURRENT, serializerVersion: TEST_SERIALIZER_VERSION });
  return { workspaceId: WorkspaceId.parse(fixture.workspaceId), docItemId: response.id, ref: response.ref };
}

function write(doc: CollabDocKey, markdown: string, fields: { authors?: string[]; operations?: CollabOperationContent[] } = {}) {
  return store.store(
    collabStoreInput({
      workspaceId: doc.workspaceId,
      docItemId: doc.docItemId,
      state: new Uint8Array(randomBytes(16)),
      projectionMd: markdown,
      appliedOperationIds: (fields.operations ?? []).map((content) => content.operationId),
      schemaVersion: CURRENT,
      authors: (fields.authors ?? []).map((id) => ActorId.parse(id)),
      ...(fields.operations === undefined ? {} : { operationContents: fields.operations }),
    }),
  );
}

async function closeWindow(doc: CollabDocKey, minutes = 11): Promise<void> {
  await testDb.db
    .update(docVersions)
    .set({ createdAt: sql`now() - make_interval(mins => ${minutes})`, updatedAt: sql`now() - make_interval(mins => ${minutes})` })
    .where(eq(docVersions.docItemId, doc.docItemId));
}

async function agentOperation(doc: CollabDocKey): Promise<DocOperationId> {
  sessionId ??= (await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId })).sessionId;
  const row = await insertDocOperationRow(testDb.db, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, actorId: fx.agentActorId, sessionId });
  return DocOperationId.parse(row.id);
}

async function versionIds(doc: CollabDocKey): Promise<string[]> {
  const rows = await testDb.db.select({ id: docVersions.id }).from(docVersions).where(eq(docVersions.docItemId, doc.docItemId)).orderBy(asc(docVersions.seq));
  return rows.map((row) => row.id);
}

async function jobsOf(operationId: string): Promise<number> {
  const result = await testDb.pool.query<{ total: number }>(`SELECT count(*)::int AS total FROM ${QUEUE_SCHEMA}.job WHERE name = 'doc-ops' AND data ->> 'operationId' = $1`, [operationId]);
  return result.rows[0]?.total ?? 0;
}

async function threeVersions() {
  const doc = await newDoc('A.');
  await write(doc, 'A.\n\nB.', { authors: [fx.actorId] });
  const op = await agentOperation(doc);
  await write(doc, 'A.\n\nB.\n\nC.', { operations: [operationContent(op, 'A.\n\nB.', 'A.\n\nB.\n\nC.')] });
  const [baseline, person, agent] = await versionIds(doc);
  if (baseline === undefined || person === undefined || agent === undefined) throw new Error('missing versions');
  return { doc, baseline, person, agent, op };
}

async function agedAt(doc: CollabDocKey, seq: number, at: SQL): Promise<void> {
  await testDb.db.update(docVersions).set({ createdAt: at, updatedAt: at }).where(and(eq(docVersions.docItemId, doc.docItemId), eq(docVersions.seq, seq)));
}

const daysAgo = (days: number, hours: number): SQL => sql`date_trunc('day', now(), 'UTC') - make_interval(days => ${days}) + make_interval(hours => ${hours})`;

async function aged(doc: CollabDocKey, seq: number, days: number, hours: number): Promise<void> {
  await agedAt(doc, seq, daysAgo(days, hours));
}

async function prunableDoc(fixture: CoreFixture = fx): Promise<CollabDocKey & { ref: string }> {
  const doc = await newDoc('0.', fixture);
  for (let index = 1; index <= 3; index += 1) {
    await closeWindow(doc, 20);
    await write(doc, `${String(index)}.`, { authors: [fixture.actorId] });
  }
  await aged(doc, 1, 41, 12);
  for (const seq of [2, 3, 4]) await aged(doc, seq, 40, 8 + seq);
  return doc;
}

type Settled<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown };

function settle<T>(promise: Promise<T>): Promise<Settled<T>> {
  return promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
}

function failureOf(result: Settled<unknown>) {
  return domainErrorOf(result.ok ? Promise.resolve(result.value) : Promise.reject(result.error instanceof Error ? result.error : new Error(String(result.error))));
}

function valueOf<T>(result: Settled<T>): T {
  if (!result.ok) throw result.error instanceof Error ? result.error : new Error(String(result.error));
  return result.value;
}

async function rowWaiters(): Promise<number> {
  return (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple'));
}

async function inOrder<A, B>(doc: CollabDocKey, first: () => Promise<A>, second: () => Promise<B>): Promise<[Settled<A>, Settled<B>]> {
  const held = await holdLock(testDb.db, (tx) => tx.select().from(items).where(eq(items.id, doc.docItemId)).for('no key update'));
  const one = settle(first());
  await waitFor(async () => (await rowWaiters()) >= 1, { timeoutMs: 10_000, description: 'the first write waits for the item row' });
  const two = settle(second());
  await waitFor(async () => (await rowWaiters()) >= 2, { timeoutMs: 10_000, description: 'the second write waits for the item row' });
  await held.release();
  return [await one, await two];
}

function holdPrune(doc: CollabDocKey) {
  return holdLock(testDb.db, async (tx) => {
    expect(await pruneDoc(tx, doc.workspaceId, doc.docItemId, 200)).toBe(true);
  });
}

async function restoreOperations(doc: CollabDocKey): Promise<string[]> {
  const rows = await testDb.db.select({ id: docOperations.id }).from(docOperations).where(and(eq(docOperations.docItemId, doc.docItemId), eq(docOperations.kind, 'restore')));
  return rows.map((row) => row.id);
}

describe('[core:doc-version-read] the list and the read of the versions', () => {
  it('[core:doc-version-read] the list goes from the newest, with authors, origin, summary and the current one', async () => {
    const { doc, baseline, person, agent } = await threeVersions();
    const list = await core.listDocVersions(fx.ctx, doc.ref, {});
    expect(list.current).toBe(agent);
    expect(list.nextCursor).toBeNull();
    expect(list.items.map((item) => [item.id, item.seq, item.via, item.current])).toEqual([
      [agent, 3, 'mcp', true],
      [person, 2, 'editor', false],
      [baseline, 1, 'baseline', false],
    ]);
    expect(list.items[0]).toMatchObject({ origin: { kind: 'session', sessionName: 'Test connection' }, authors: [{ id: fx.agentActorId, kind: 'agent' }], summary: { added: 1, removed: 0, changed: 0 } });
    expect(list.items[1]).toMatchObject({ origin: { kind: 'none' }, authors: [{ id: fx.actorId, kind: 'user' }] });
  });

  it('[core:doc-version-read] a doc no one opened yet has no version and no current one', async () => {
    const { response } = await core.createDoc(fx.ctx, { title: 'No versions', location: { kind: 'space', id: fx.spaceId }, contentMd: 'A.' }, key());
    expect(await core.listDocVersions(fx.ctx, response.ref, {})).toEqual({ items: [], nextCursor: null, current: null });
  });

  it('[core:doc-version-read] the pages hold 50 versions and the cursor goes on from the last seq', async () => {
    const doc = await newDoc('0.');
    for (let index = 1; index <= DOC_VERSION_PAGE_SIZE; index += 1) {
      await closeWindow(doc);
      await write(doc, `${String(index)}.`, { authors: [fx.actorId] });
    }
    const first = await core.listDocVersions(fx.ctx, doc.docItemId, {});
    expect(first.items).toHaveLength(DOC_VERSION_PAGE_SIZE);
    expect(first.items[0]?.seq).toBe(DOC_VERSION_PAGE_SIZE + 1);
    expect(first.nextCursor).not.toBeNull();
    const second = await core.listDocVersions(fx.ctx, doc.docItemId, { cursor: first.nextCursor ?? '' });
    expect(second.items.map((item) => item.seq)).toEqual([1]);
    expect(second.nextCursor).toBeNull();
    expect(await domainErrorOf(core.listDocVersions(fx.ctx, doc.ref, { cursor: first.nextCursor ?? '' }))).toMatchObject({ kind: 'validation' });
  });

  it('[core:doc-version-read] the read compares with the previous version or the current one, with the blocks of each passage', async () => {
    const { doc, baseline, person, agent } = await threeVersions();
    const first = await core.readDocVersion(fx.ctx, doc.ref, baseline, {});
    expect(first).toMatchObject({ contentMd: 'A.', compare: 'previous', comparedWith: null, blocks: [{ markdown: 'A.' }] });
    expect(first.hunks).toMatchObject([{ kind: 'added', before: [], after: [{ markdown: 'A.' }] }]);
    const middle = await core.readDocVersion(fx.ctx, doc.ref, person, { compare: 'current' });
    expect(middle).toMatchObject({ compare: 'current', comparedWith: agent, version: { id: person, current: false } });
    expect(middle.hunks).toMatchObject([{ kind: 'added', before: [], after: [{ markdown: 'C.' }] }]);
    expect(middle.hunks[0]?.id).toMatch(/^c:/);
    const last = await core.readDocVersion(fx.ctx, doc.ref, agent, { compare: 'current' });
    expect(last).toMatchObject({ comparedWith: agent, hunks: [] });
    expect((await core.readDocVersion(fx.ctx, doc.ref, agent, {})).comparedWith).toBe(person);
  });

  it("[core:doc-version-read] another doc's version, an archived or trashed doc and a doc outside the token root are not_found; an agent reads inside its root", async () => {
    const { doc, person } = await threeVersions();
    const other = await newDoc('Other.');
    expect(await domainErrorOf(core.readDocVersion(fx.ctx, other.ref, person, {}))).toEqual({ kind: 'not_found', resource: 'doc' });
    const agent = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: (await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: `Agent ${randomUUID()}` })).id });
    expect((await core.listDocVersions(agent.ctx, doc.ref, {})).items).toHaveLength(3);
    const elsewhere = await createSpace(testDb.db, { workspaceId: fx.workspaceId });
    const rooted = await grantAgentSession(testDb.db, {
      ctx: fx.ctx,
      agentActorId: (await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: `Agent ${randomUUID()}` })).id,
      root: { kind: 'space', id: elsewhere.id },
    });
    expect(await domainErrorOf(core.listDocVersions(rooted.ctx, doc.ref, {}))).toEqual({ kind: 'not_found', resource: 'doc' });
    await core.archiveDoc(fx.ctx, doc.docItemId, key());
    expect(await domainErrorOf(core.listDocVersions(fx.ctx, doc.ref, {}))).toEqual({ kind: 'not_found', resource: 'doc' });
    await core.deleteDoc(fx.ctx, other.docItemId, key());
    expect(await domainErrorOf(core.readDocVersion(fx.ctx, other.ref, person, {}))).toEqual({ kind: 'not_found', resource: 'doc' });
  });

  it('[core:doc-version-read] the Brain origin brings the conversation only to its author; a restore points to the restored version', async () => {
    const doc = await newDoc('A.');
    const brain = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Brain' });
    await testDb.db.update(actors).set({ systemKey: 'brain' }).where(eq(actors.id, brain.id));
    const { item: conversation } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId });
    const message = await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: conversation.id, role: 'assistant' });
    const row = await insertDocOperationRow(testDb.db, {
      workspaceId: doc.workspaceId,
      docItemId: doc.docItemId,
      actorId: brain.id,
      kind: 'edit',
      contentMd: '',
      payload: { mode: 'replace_doc', contentMd: 'Brain.' },
      key: `${message.id}:1`,
    });
    await write(doc, 'Brain.', { operations: [operationContent(DocOperationId.parse(row.id), 'A.', 'Brain.')] });
    const mine = await core.listDocVersions(fx.ctx, doc.ref, {});
    const loose = await insertDocOperationRow(testDb.db, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, actorId: brain.id, kind: 'edit', contentMd: '', payload: { mode: 'replace_doc', contentMd: 'Loose.' }, key: `edit-${randomUUID()}` });
    expect(mine.items[0]).toMatchObject({ via: 'brain', origin: { kind: 'brain', conversationId: conversation.id, messageId: message.id } });
    const colleague = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Coworker' });
    const theirs = await core.listDocVersions({ workspaceId: fx.workspaceId, actorId: colleague.actor.id }, doc.ref, {});
    expect(theirs.items[0]).toMatchObject({ origin: { kind: 'brain', conversationId: null, messageId: null } });

    await write(doc, 'Loose.', { operations: [operationContent(DocOperationId.parse(loose.id), 'Brain.', 'Loose.')] });
    expect((await core.listDocVersions(fx.ctx, doc.ref, {})).items[0]).toMatchObject({ via: 'brain', origin: { kind: 'brain', conversationId: null, messageId: null } });
    const [baseline] = await versionIds(doc);
    const latest = (await core.listDocVersions(fx.ctx, doc.ref, {})).current ?? '';
    const { response } = await core.restoreDocVersion(fx.ctx, doc.ref, baseline ?? '', { baseVersionId: latest }, key());
    await write(doc, 'A.', { operations: [operationContent(response.operationId, 'Loose.', 'A.')] });
    const restored = await core.listDocVersions(fx.ctx, doc.ref, {});
    expect(restored.items[0]).toMatchObject({ via: 'restore', origin: { kind: 'restore', versionId: baseline, seq: 1 }, authors: [{ id: fx.actorId }] });
  });
});

describe('[core:doc-version-restore] the person restores a version', () => {
  it('[core:doc-version-restore] the whole restore writes the operation, the job and the activity, without revision, and repeats with the same key', async () => {
    const { doc, baseline, agent } = await threeVersions();
    const revision = (await core.getDoc(fx.ctx, doc.ref)).revision;
    const idempotencyKey = key();
    const first = await core.restoreDocVersion(fx.ctx, doc.ref, baseline, { baseVersionId: agent }, idempotencyKey);
    expect(first).toMatchObject({ replayed: false, response: { kind: 'queued' } });
    const operationId = first.response.operationId;
    const [operation] = await testDb.db.select().from(docOperations).where(eq(docOperations.id, operationId));
    expect(operation).toMatchObject({ kind: 'restore', actorId: fx.actorId, sessionId: null, key: idempotencyKey, appliedAt: null, errorCode: null });
    expect(operation?.payload).toMatchObject({ versionId: baseline, baseVersionId: agent, hunks: null });
    expect(await jobsOf(operationId)).toBe(1);
    const entries = await testDb.db.select().from(activity).where(and(eq(activity.itemId, doc.docItemId), eq(activity.operation, 'restore_doc_version')));
    expect(entries).toMatchObject([{ actorId: fx.actorId, before: { versionId: agent }, after: { fromVersionId: baseline, operationId }, revision: null }]);
    expect((await core.getDoc(fx.ctx, doc.ref)).revision).toBe(revision);
    expect(await core.readDocRestore(fx.ctx, doc.ref, operationId)).toEqual({ state: 'pending', errorCode: null, versionId: null, previousVersionId: null });
    const again = await core.restoreDocVersion(fx.ctx, doc.ref, baseline, { baseVersionId: agent }, idempotencyKey);
    expect(again).toEqual({ replayed: true, response: first.response });
    expect(await jobsOf(operationId)).toBe(1);
  });

  it('[core:doc-version-restore] some passages carry the plan; how it ended: applied with the new version and the previous one, or failed with the code', async () => {
    const { doc, agent } = await threeVersions();
    await write(doc, 'A.\n\nC.', { authors: [fx.actorId] });
    const current = (await core.listDocVersions(fx.ctx, doc.ref, {})).current ?? '';
    const compared = await core.readDocVersion(fx.ctx, doc.ref, agent, { compare: 'current' });
    const hunks = compared.hunks.map((hunk) => hunk.id);
    expect(hunks).toHaveLength(1);
    const { response } = await core.restoreDocVersion(fx.ctx, doc.ref, agent, { baseVersionId: current, hunks }, key());
    const [operation] = await testDb.db.select({ payload: docOperations.payload }).from(docOperations).where(eq(docOperations.id, response.operationId));
    expect(operation?.payload).toMatchObject({ hunks: [{ versionStart: 1, versionCount: 1, baseStart: 1, baseCount: 0, expected: [] }] });
    await write(doc, 'A.\n\nB.\n\nC.', { operations: [operationContent(response.operationId, 'A.\n\nC.', 'A.\n\nB.\n\nC.')] });
    const outcome = await core.readDocRestore(fx.ctx, doc.ref, response.operationId);
    expect(outcome).toMatchObject({ state: 'applied', errorCode: null, previousVersionId: current });
    expect(outcome.versionId).toBe((await core.listDocVersions(fx.ctx, doc.ref, {})).current);

    expect(await domainErrorOf(core.restoreDocVersion(fx.ctx, doc.ref, agent, { baseVersionId: outcome.versionId ?? '' }, key()))).toMatchObject({ kind: 'validation' });
    const lastBase = (await core.listDocVersions(fx.ctx, doc.ref, {})).current ?? '';
    const [baseline] = await versionIds(doc);
    const refused = await core.restoreDocVersion(fx.ctx, doc.ref, baseline ?? '', { baseVersionId: lastBase }, key());
    await store.failOperation({ workspaceId: doc.workspaceId, docItemId: doc.docItemId, operationId: refused.response.operationId, code: 'changed_after' });
    expect(await core.readDocRestore(fx.ctx, doc.ref, refused.response.operationId)).toEqual({ state: 'failed', errorCode: 'changed_after', versionId: null, previousVersionId: null });
    const noop = await core.restoreDocVersion(fx.ctx, doc.ref, baseline ?? '', { baseVersionId: lastBase }, key());
    await write(doc, 'A.\n\nB.\n\nC.', { operations: [operationContent(noop.response.operationId, 'A.\n\nB.\n\nC.', 'A.\n\nB.\n\nC.')] });
    expect(await core.readDocRestore(fx.ctx, doc.ref, noop.response.operationId)).toEqual({ state: 'applied', errorCode: null, versionId: null, previousVersionId: null });
    expect(await domainErrorOf(core.readDocRestore(fx.ctx, doc.ref, randomUUID()))).toEqual({ kind: 'not_found', resource: 'doc' });
  });

  it('[core:doc-version-restore] the refusals write nothing: stale base, the same content, a passage no longer there, another doc and an agent', async () => {
    const { doc, baseline, person, agent } = await threeVersions();
    const other = await newDoc('Other.');
    const operations = async () => (await testDb.db.select({ id: docOperations.id }).from(docOperations).where(and(eq(docOperations.docItemId, doc.docItemId), eq(docOperations.kind, 'restore')))).length;
    expect(await domainErrorOf(core.restoreDocVersion(fx.ctx, doc.ref, baseline, { baseVersionId: person }, key()))).toEqual({ kind: 'conflict', reason: 'revision' });
    expect(await domainErrorOf(core.restoreDocVersion(fx.ctx, doc.ref, agent, { baseVersionId: agent }, key()))).toEqual({ kind: 'validation', issues: [{ path: ['versionId'], code: 'unchanged' }] });
    expect(await domainErrorOf(core.restoreDocVersion(fx.ctx, doc.ref, person, { baseVersionId: agent, hunks: ['c:0123456789abcdef'] }, key()))).toEqual({ kind: 'conflict', reason: 'revision' });
    const [otherVersion] = await versionIds(other);
    expect(await domainErrorOf(core.restoreDocVersion(fx.ctx, doc.ref, otherVersion ?? '', { baseVersionId: agent }, key()))).toEqual({ kind: 'not_found', resource: 'doc' });
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: (await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: `Agent ${randomUUID()}` })).id });
    expect(await domainErrorOf(core.restoreDocVersion(grant.ctx, doc.ref, baseline, { baseVersionId: agent }, key()))).toMatchObject({ kind: 'forbidden' });
    expect(await domainErrorOf(core.restoreDocVersion(fx.ctx, doc.ref, 'x', { baseVersionId: agent }, key()))).toMatchObject({ kind: 'validation' });
    expect(await operations()).toBe(0);
  });

  it('[core:doc-version-restore] the restore waits for the collab write of the same doc and sees its version as the base', async () => {
    const { doc, baseline, agent } = await threeVersions();
    const [written, restored] = await inOrder(
      doc,
      () => write(doc, 'Written before.', { authors: [fx.actorId] }),
      () => core.restoreDocVersion(fx.ctx, doc.ref, baseline, { baseVersionId: agent }, key()),
    );
    expect(valueOf(written)).toMatchObject({ kind: 'stored', changed: true });
    expect(await failureOf(restored)).toEqual({ kind: 'conflict', reason: 'revision' });
    const current = (await core.listDocVersions(fx.ctx, doc.ref, {})).current ?? '';
    expect((await core.restoreDocVersion(fx.ctx, doc.ref, baseline, { baseVersionId: current }, key())).response.kind).toBe('queued');
  });

  it('[core:doc-version-restore] the same key in parallel queues one operation and one job; the same key with another body is conflict idempotency', async () => {
    const { doc, baseline, person, agent } = await threeVersions();
    const idempotencyKey = key();
    const [one, two] = await Promise.all([
      core.restoreDocVersion(fx.ctx, doc.ref, baseline, { baseVersionId: agent }, idempotencyKey),
      core.restoreDocVersion(fx.ctx, doc.ref, baseline, { baseVersionId: agent }, idempotencyKey),
    ]);
    expect(one.response).toEqual(two.response);
    expect([one.replayed, two.replayed].sort()).toEqual([false, true]);
    expect(await restoreOperations(doc)).toEqual([one.response.operationId]);
    expect(await jobsOf(one.response.operationId)).toBe(1);
    expect(await domainErrorOf(core.restoreDocVersion(fx.ctx, doc.ref, person, { baseVersionId: agent }, idempotencyKey))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect(await restoreOperations(doc)).toHaveLength(1);
  });

  it('[core:doc-version-restore] an archived or trashed doc is not_found, with nothing written', async () => {
    const { doc, baseline, agent } = await threeVersions();
    await core.archiveDoc(fx.ctx, doc.docItemId, key());
    expect(await domainErrorOf(core.restoreDocVersion(fx.ctx, doc.ref, baseline, { baseVersionId: agent }, key()))).toEqual({ kind: 'not_found', resource: 'doc' });
    await core.restoreDoc(fx.ctx, doc.docItemId, key());
    await core.deleteDoc(fx.ctx, doc.docItemId, key());
    expect(await domainErrorOf(core.restoreDocVersion(fx.ctx, doc.ref, baseline, { baseVersionId: agent }, key()))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await restoreOperations(doc)).toEqual([]);
  });

  it("[core:doc-version-restore] the outcome of an append or an edit of the doc, or of another workspace's restore, is not_found; a pending restore is no agent editing", async () => {
    const { doc, op } = await threeVersions();
    expect(await domainErrorOf(core.readDocRestore(fx.ctx, doc.ref, op))).toEqual({ kind: 'not_found', resource: 'doc' });
    const edit = await insertDocOperationRow(testDb.db, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, actorId: fx.agentActorId, kind: 'edit', contentMd: '', payload: { mode: 'replace_doc', contentMd: 'X.' } });
    expect(await domainErrorOf(core.readDocRestore(fx.ctx, doc.ref, edit.id))).toEqual({ kind: 'not_found', resource: 'doc' });

    const elsewhere = await createCoreFixture(testDb.db, 'Another workspace of the history');
    const foreign = await newDoc('Outside.', elsewhere);
    await write(foreign, 'Outside, changed.', { authors: [elsewhere.actorId] });
    const foreignList = await core.listDocVersions(elsewhere.ctx, foreign.ref, {});
    const foreignRestore = await core.restoreDocVersion(elsewhere.ctx, foreign.ref, foreignList.items.at(-1)?.id ?? '', { baseVersionId: foreignList.current ?? '' }, key());
    expect(await domainErrorOf(core.readDocRestore(fx.ctx, doc.ref, foreignRestore.response.operationId))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect((await core.readDocRestore(elsewhere.ctx, foreign.ref, foreignRestore.response.operationId)).state).toBe('pending');

    const quiet = await newDoc('Only from the person.');
    await write(quiet, 'Only from the person, changed.', { authors: [fx.actorId] });
    const quietList = await core.listDocVersions(fx.ctx, quiet.ref, {});
    await core.restoreDocVersion(fx.ctx, quiet.ref, quietList.items.at(-1)?.id ?? '', { baseVersionId: quietList.current ?? '' }, key());
    expect((await core.getDoc(fx.ctx, quiet.ref)).agentEditors).toEqual([]);
  });

  it('[core:doc-version-restore] the restore span carries only the usual attributes: no id, ref nor text', async () => {
    const { doc, baseline, agent } = await threeVersions();
    exporter.reset();
    const { response } = await core.restoreDocVersion(fx.ctx, doc.ref, baseline, { baseVersionId: agent }, key());
    const spans = exporter.getFinishedSpans().filter((span) => span.name === 'doc_version.restore');
    expect(spans).toHaveLength(1);
    for (const span of spans) {
      expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'docs' });
      for (const name of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(name)).toBe(true);
      const exported = JSON.stringify({ attributes: span.attributes, events: span.events, links: span.links, status: span.status });
      for (const content of [doc.ref, doc.docItemId, baseline, agent, response.operationId, 'A.', 'B.', 'C.']) expect(exported).not.toContain(content);
    }
  });
});

describe('[core:doc-version-pending] a pending restore in the pre-flight of the agent writes', () => {
  it('[core:doc-version-pending] whole: the version Markdown; some passages: the base with them swapped; a version gone: nothing', async () => {
    const { doc, baseline, person, agent } = await threeVersions();
    const pending = () => inTransaction(testDb.db, (tx) => readPendingDocState(tx, doc.workspaceId, doc.docItemId));
    const whole = await core.restoreDocVersion(fx.ctx, doc.ref, baseline, { baseVersionId: agent }, key());
    expect((await pending()).effectiveMd).toBe('A.');
    await store.failOperation({ workspaceId: doc.workspaceId, docItemId: doc.docItemId, operationId: whole.response.operationId, code: 'apply_failed' });
    const compared = await core.readDocVersion(fx.ctx, doc.ref, person, { compare: 'current' });
    const passage = await core.restoreDocVersion(fx.ctx, doc.ref, person, { baseVersionId: agent, hunks: compared.hunks.map((hunk) => hunk.id) }, key());
    expect((await pending()).effectiveMd).toBe('A.\n\nB.');
    await store.failOperation({ workspaceId: doc.workspaceId, docItemId: doc.docItemId, operationId: passage.response.operationId, code: 'apply_failed' });
    await insertDocOperationRow(testDb.db, {
      workspaceId: doc.workspaceId,
      docItemId: doc.docItemId,
      actorId: fx.actorId,
      kind: 'restore',
      contentMd: '',
      payload: { versionId: randomUUID(), baseVersionId: agent, baseContentHash: '0'.repeat(64), hunks: null },
    });
    const state = await pending();
    expect(state.pending).toEqual([]);
    expect(state.effectiveMd).toBe(state.projectionMd);
    await insertDocOperationRow(testDb.db, {
      workspaceId: doc.workspaceId,
      docItemId: doc.docItemId,
      actorId: fx.actorId,
      kind: 'restore',
      contentMd: '',
      payload: {
        versionId: person,
        baseVersionId: randomUUID(),
        baseContentHash: '0'.repeat(64),
        hunks: [{ id: 'c:0123456789abcdef', versionStart: 0, versionCount: 1, baseStart: 0, baseCount: 0, expected: [], anchorBefore: null, anchorAfter: null }],
      },
    });
    expect((await pending()).pending).toEqual([]);
    await insertDocOperationRow(testDb.db, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, actorId: fx.actorId, kind: 'undo', contentMd: '', payload: {} });
    expect((await pending()).pending).toEqual([]);
    const hunk = (versionStart: number, baseStart: number) => ({ id: `c:${String(baseStart).repeat(16)}`, versionStart, versionCount: 1, baseStart, baseCount: 1, expected: ['0123456789abcdef'], anchorBefore: null, anchorAfter: null });
    await insertDocOperationRow(testDb.db, {
      workspaceId: doc.workspaceId,
      docItemId: doc.docItemId,
      actorId: fx.actorId,
      kind: 'restore',
      contentMd: '',
      payload: { versionId: person, baseVersionId: agent, baseContentHash: '0'.repeat(64), hunks: [hunk(1, 0), hunk(0, 2)] },
    });
    expect((await pending()).effectiveMd).toBe('B.\n\nB.\n\nA.');
  });

  it('[core:doc-version-pending] an agent edit against the text a pending restore brings back is accepted', async () => {
    const { doc, baseline, agent } = await threeVersions();
    await core.restoreDocVersion(fx.ctx, doc.ref, baseline, { baseVersionId: agent }, key());
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: (await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: `Agent ${randomUUID()}` })).id });
    expect(await domainErrorOf(core.editDoc(grant.ctx, doc.ref, { edits: [{ oldText: 'C.', newText: 'Y.' }] }, key()))).toMatchObject({ kind: 'validation' });
    const edited = await core.editDoc(grant.ctx, doc.ref, { edits: [{ oldText: 'A.', newText: 'Z.' }] }, key());
    expect(edited.response).toMatchObject({ status: 'queued' });
  });
});

describe('[core:doc-version-prune] the daily prune', () => {
  it('[core:doc-version-prune] of the old editor versions of a day only the last stays; the baseline, the ones next to an operation and the restored stay', async () => {
    const doc = await newDoc('0.');
    for (let index = 1; index <= 4; index += 1) {
      await closeWindow(doc, 20);
      await write(doc, `${String(index)}.`, { authors: [fx.actorId] });
    }
    const op = await agentOperation(doc);
    await write(doc, '5.', { operations: [operationContent(op, '4.', '5.')] });
    await closeWindow(doc, 20);
    await write(doc, '6.', { authors: [fx.actorId] });
    for (const seq of [1, 2, 3, 4, 5, 6]) await aged(doc, seq, 40, 10 + seq);
    const before = await versionIds(doc);
    expect(await workspacesWithPrunableDocVersions(testDb.db)).toContain(fx.workspaceId);
    expect(await pruneDocVersions(testDb.db, fx.workspaceId)).toEqual({ pruned: 1, skipped: 0 });
    const after = await versionIds(doc);
    expect(after).toEqual([before[0], before[4], before[5], before[6]]);
    expect(await pruneDocVersions(testDb.db, fx.workspaceId)).toEqual({ pruned: 0, skipped: 0 });
  });

  it('[core:doc-version-prune] a doc being written is skipped and pruned on the next run; small batches prune everything', async () => {
    const doc = await prunableDoc();
    const held = await holdLock(testDb.db, (tx) => tx.select().from(items).where(eq(items.id, doc.docItemId)).for('no key update'));
    expect(await pruneDocVersions(testDb.db, fx.workspaceId)).toEqual({ pruned: 0, skipped: 1 });
    await held.release();
    expect(await pruneDocVersions(testDb.db, fx.workspaceId, { batchSize: 1 })).toEqual({ pruned: 1, skipped: 0 });
    expect(await versionIds(doc)).toHaveLength(2);
  });

  it('[core:doc-version-prune] a version a restore points to, or a pending restore cites, stays', async () => {
    const doc = await newDoc('0.');
    for (let index = 1; index <= 3; index += 1) {
      await closeWindow(doc, 20);
      await write(doc, `${String(index)}.`, { authors: [fx.actorId] });
    }
    const ids = await versionIds(doc);
    await core.restoreDocVersion(fx.ctx, doc.ref, ids[1] ?? '', { baseVersionId: ids[3] ?? '' }, key());
    for (const seq of [2, 3]) await aged(doc, seq, 39, 10 + seq);
    await pruneDocVersions(testDb.db, fx.workspaceId);
    expect(await versionIds(doc)).toEqual(ids);
  });

  it('[core:doc-version-prune] the 30 days are strict, by the database clock: a minute before the cut leaves, a minute after stays', async () => {
    const doc = await newDoc('0.');
    for (let index = 1; index <= 5; index += 1) {
      await closeWindow(doc, 20);
      await write(doc, `${String(index)}.`, { authors: [fx.actorId] });
    }
    const cut = sql`now() - make_interval(days => 30)`;
    await aged(doc, 1, 60, 12);
    await agedAt(doc, 2, sql`date_trunc('day', ${cut} - interval '1 minute', 'UTC')`);
    await agedAt(doc, 3, sql`${cut} - interval '1 minute'`);
    await agedAt(doc, 4, sql`date_trunc('day', ${cut} - interval '1 minute', 'UTC') + interval '1 day' - interval '1 millisecond'`);
    await agedAt(doc, 5, sql`${cut} + interval '1 minute'`);
    await agedAt(doc, 6, sql`date_trunc('day', ${cut} + interval '1 minute', 'UTC') + interval '1 day' - interval '1 millisecond'`);
    const ids = await versionIds(doc);
    await pruneDocVersions(testDb.db, fx.workspaceId);
    expect(await versionIds(doc)).toEqual([ids[0], ids[3], ids[4], ids[5]]);
  });

  it('[core:doc-version-prune] archived and trashed docs are pruned too; only the asked workspace; a workspace with nothing to prune is not listed', async () => {
    const archived = await prunableDoc();
    const trashed = await prunableDoc();
    await core.archiveDoc(fx.ctx, archived.docItemId, key());
    await core.deleteDoc(fx.ctx, trashed.docItemId, key());
    const elsewhere = await createCoreFixture(testDb.db, 'Another workspace of the pruning');
    const foreign = await prunableDoc(elsewhere);
    const quietFixture = await createCoreFixture(testDb.db, 'Workspace without pruning');
    const quiet = await newDoc('0.', quietFixture);
    for (let index = 1; index <= 3; index += 1) {
      await closeWindow(quiet, 20);
      await write(quiet, `${String(index)}.`, { authors: [quietFixture.actorId] });
    }
    await aged(quiet, 2, 50, 12);
    await aged(quiet, 3, 45, 12);

    const listed = await workspacesWithPrunableDocVersions(testDb.db);
    expect(listed.filter((id) => id === fx.workspaceId)).toHaveLength(1);
    expect(listed).toContain(elsewhere.workspaceId);
    expect(listed).not.toContain(quietFixture.workspaceId);
    expect(await pruneDocVersions(testDb.db, quietFixture.workspaceId)).toEqual({ pruned: 0, skipped: 0 });
    expect(await versionIds(quiet)).toHaveLength(4);

    expect(await pruneDocVersions(testDb.db, fx.workspaceId)).toEqual({ pruned: 2, skipped: 0 });
    expect(await versionIds(archived)).toHaveLength(2);
    expect(await versionIds(trashed)).toHaveLength(2);
    expect(await versionIds(foreign)).toHaveLength(4);
    expect(await workspacesWithPrunableDocVersions(testDb.db)).not.toContain(fx.workspaceId);
  });

  it('[core:doc-version-prune] the prune span carries only the usual attributes: no id nor counter', async () => {
    const doc = await prunableDoc();
    const ids = await versionIds(doc);
    exporter.reset();
    expect(await pruneDocVersions(testDb.db, fx.workspaceId)).toEqual({ pruned: 1, skipped: 0 });
    const spans = exporter.getFinishedSpans().filter((span) => span.name === 'doc_version.prune');
    expect(spans).toHaveLength(1);
    for (const span of spans) {
      expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'docs' });
      const exported = JSON.stringify({ attributes: span.attributes, events: span.events, links: span.links, status: span.status });
      for (const content of [doc.ref, doc.docItemId, ...ids]) expect(exported).not.toContain(content);
    }
  });
});

describe('[core:doc-version-concurrency] the restore, the prune and the purge against the collab write, under the item row lock', () => {
  it('[core:doc-version-concurrency] a restore against a write that moves the base, in both orders: the write first makes it conflict revision; the restore first queues it and the write still writes', async () => {
    const writeFirst = await threeVersions();
    const [written, refused] = await inOrder(
      writeFirst.doc,
      () => write(writeFirst.doc, 'A.\n\nNew.', { authors: [fx.actorId] }),
      () => core.restoreDocVersion(fx.ctx, writeFirst.doc.ref, writeFirst.baseline, { baseVersionId: writeFirst.agent }, key()),
    );
    expect(valueOf(written)).toMatchObject({ kind: 'stored', changed: true });
    expect(await failureOf(refused)).toEqual({ kind: 'conflict', reason: 'revision' });
    expect(await restoreOperations(writeFirst.doc)).toEqual([]);

    const restoreFirst = await threeVersions();
    const [queued, stored] = await inOrder(
      restoreFirst.doc,
      () => core.restoreDocVersion(fx.ctx, restoreFirst.doc.ref, restoreFirst.baseline, { baseVersionId: restoreFirst.agent }, key()),
      () => write(restoreFirst.doc, 'A.\n\nNew.', { authors: [fx.actorId] }),
    );
    const operationId = valueOf(queued).response.operationId;
    expect(await restoreOperations(restoreFirst.doc)).toEqual([operationId]);
    expect(valueOf(stored)).toMatchObject({ kind: 'stored', changed: true });
    const list = await core.listDocVersions(fx.ctx, restoreFirst.doc.ref, {});
    expect(list.items.map((item) => item.via)).toEqual(['editor', 'mcp', 'editor', 'baseline']);
    expect(await core.readDocRestore(fx.ctx, restoreFirst.doc.ref, operationId)).toMatchObject({ state: 'pending' });
  });

  it('[core:doc-version-concurrency] a restore against a restore with the same base, in both orders: the second one has the base moved; once the first ends, a new one passes', async () => {
    for (const wholeFirst of [true, false]) {
      const { doc, baseline, person, agent } = await threeVersions();
      const passage = (await core.readDocVersion(fx.ctx, doc.ref, person, { compare: 'current' })).hunks.map((hunk) => hunk.id);
      const whole = () => core.restoreDocVersion(fx.ctx, doc.ref, baseline, { baseVersionId: agent }, key());
      const some = () => core.restoreDocVersion(fx.ctx, doc.ref, person, { baseVersionId: agent, hunks: passage }, key());
      const [first, second] = await inOrder(doc, wholeFirst ? whole : some, wholeFirst ? some : whole);
      const operationId = valueOf(first).response.operationId;
      expect(await failureOf(second)).toEqual({ kind: 'conflict', reason: 'revision' });
      expect(await restoreOperations(doc)).toEqual([operationId]);
      expect(await jobsOf(operationId)).toBe(1);
      await store.failOperation({ workspaceId: doc.workspaceId, docItemId: doc.docItemId, operationId, code: 'changed_after' });
      const next = await core.restoreDocVersion(fx.ctx, doc.ref, baseline, { baseVersionId: agent }, key());
      await write(doc, 'A.', { operations: [operationContent(next.response.operationId, 'A.\n\nB.\n\nC.', 'A.')] });
      const current = (await core.listDocVersions(fx.ctx, doc.ref, {})).current ?? '';
      expect(await domainErrorOf(core.restoreDocVersion(fx.ctx, doc.ref, person, { baseVersionId: agent }, key()))).toEqual({ kind: 'conflict', reason: 'revision' });
      expect((await core.restoreDocVersion(fx.ctx, doc.ref, person, { baseVersionId: current }, key())).response.kind).toBe('queued');
    }
  });

  it('[core:doc-version-concurrency] the prune against a write, in both orders: the doc being written is skipped, the prune first makes the write wait; the last version never leaves', async () => {
    const writeFirst = await prunableDoc();
    const [, , , last] = await versionIds(writeFirst);
    const held = await holdLock(testDb.db, (tx) => tx.select().from(items).where(eq(items.id, writeFirst.docItemId)).for('no key update'));
    const writing = settle(write(writeFirst, 'New.', { authors: [fx.actorId] }));
    await waitFor(async () => (await rowWaiters()) >= 1, { timeoutMs: 10_000, description: 'the write waits for the item row' });
    expect(await pruneDocVersions(testDb.db, fx.workspaceId)).toEqual({ pruned: 0, skipped: 1 });
    await held.release();
    expect(valueOf(await writing)).toMatchObject({ kind: 'stored', changed: true });
    expect(await pruneDocVersions(testDb.db, fx.workspaceId)).toEqual({ pruned: 1, skipped: 0 });
    const afterWrite = await versionIds(writeFirst);
    expect(afterWrite).toHaveLength(3);
    expect(afterWrite[1]).toBe(last);

    const pruneFirst = await prunableDoc();
    const [, , , pruneLast] = await versionIds(pruneFirst);
    const pruning = await holdPrune(pruneFirst);
    const waiting = settle(write(pruneFirst, 'New.', { authors: [fx.actorId] }));
    await waitFor(async () => (await rowWaiters()) >= 1, { timeoutMs: 10_000, description: 'the write waits for the prune' });
    await pruning.release();
    expect(valueOf(await waiting)).toMatchObject({ kind: 'stored', changed: true });
    const rows = await core.listDocVersions(fx.ctx, pruneFirst.ref, {});
    expect(rows.items.map((item) => [item.seq, item.via])).toEqual([
      [5, 'editor'],
      [4, 'editor'],
      [1, 'baseline'],
    ]);
    expect(rows.items[1]?.id).toBe(pruneLast);
  });

  it('[core:doc-version-concurrency] two prunes of the same workspace at once: the second skips the doc the first holds, and nothing is deleted twice', async () => {
    const doc = await prunableDoc();
    const ids = await versionIds(doc);
    const first = await holdPrune(doc);
    expect(await pruneDocVersions(testDb.db, fx.workspaceId)).toEqual({ pruned: 0, skipped: 1 });
    await first.release();
    expect(await versionIds(doc)).toEqual([ids[0], ids[3]]);
    expect(await pruneDocVersions(testDb.db, fx.workspaceId)).toEqual({ pruned: 0, skipped: 0 });

    const other = await prunableDoc();
    const otherIds = await versionIds(other);
    await Promise.all([pruneDocVersions(testDb.db, fx.workspaceId), pruneDocVersions(testDb.db, fx.workspaceId)]);
    expect(await versionIds(other)).toEqual([otherIds[0], otherIds[3]]);
  });

  it('[core:doc-version-concurrency] the prune between queueing and applying a restore, in both orders: the cited version stays and the restore applies; pruned first, the restore is not_found', async () => {
    const restoreFirst = await prunableDoc();
    const ids = await versionIds(restoreFirst);
    const { response } = await core.restoreDocVersion(fx.ctx, restoreFirst.ref, ids[1] ?? '', { baseVersionId: ids[3] ?? '' }, key());
    expect(await pruneDocVersions(testDb.db, fx.workspaceId)).toEqual({ pruned: 1, skipped: 0 });
    expect(await versionIds(restoreFirst)).toEqual([ids[0], ids[1], ids[3]]);
    await write(restoreFirst, '1.', { operations: [operationContent(response.operationId, '3.', '1.')] });
    expect((await core.listDocVersions(fx.ctx, restoreFirst.ref, {})).items[0]).toMatchObject({ via: 'restore', origin: { kind: 'restore', versionId: ids[1] } });
    await pruneDocVersions(testDb.db, fx.workspaceId);
    expect(await versionIds(restoreFirst)).toHaveLength(4);

    const pruneFirst = await prunableDoc();
    const pruneIds = await versionIds(pruneFirst);
    const pruning = await holdPrune(pruneFirst);
    const restoring = settle(core.restoreDocVersion(fx.ctx, pruneFirst.ref, pruneIds[1] ?? '', { baseVersionId: pruneIds[3] ?? '' }, key()));
    await waitFor(async () => (await rowWaiters()) >= 1, { timeoutMs: 10_000, description: 'the restore waits for the prune' });
    await pruning.release();
    expect(await failureOf(await restoring)).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await restoreOperations(pruneFirst)).toEqual([]);
  });

  it('[core:doc-version-concurrency] the trash and purge against a write, in both orders: the write first keeps its version until the purge erases everything; the trash first makes the write not_found', async () => {
    const writeFirst = await newDoc('A.');
    const [stored, trashed] = await inOrder(
      writeFirst,
      () => write(writeFirst, 'B.', { authors: [fx.actorId] }),
      () => core.deleteDoc(fx.ctx, writeFirst.docItemId, key()),
    );
    expect(valueOf(stored)).toMatchObject({ kind: 'stored', changed: true });
    valueOf(trashed);
    expect(await versionIds(writeFirst)).toHaveLength(2);
    await core.purgeTrashedDoc(fx.ctx, writeFirst.docItemId, key());
    expect(await versionIds(writeFirst)).toEqual([]);

    const trashFirst = await newDoc('A.');
    const [deleted, refused] = await inOrder(
      trashFirst,
      () => core.deleteDoc(fx.ctx, trashFirst.docItemId, key()),
      () => write(trashFirst, 'B.', { authors: [fx.actorId] }),
    );
    valueOf(deleted);
    expect(valueOf(refused)).toEqual({ kind: 'not_found' });
    expect(await versionIds(trashFirst)).toHaveLength(1);
    await core.purgeTrashedDoc(fx.ctx, trashFirst.docItemId, key());
    expect(await versionIds(trashFirst)).toEqual([]);
  });
});

describe('[core:doc-version-updated-by] who the header says changed the doc', () => {
  it('[core:doc-version-updated-by] the last version author when there is no activity of the revision; the activity actor when there is', async () => {
    const doc = await newDoc('A.');
    const colleague = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Coworker' });
    await write(doc, 'B.', { authors: [colleague.actor.id] });
    expect((await core.getDoc(fx.ctx, doc.ref)).updatedByActorId).toBe(colleague.actor.id);
    const op = await agentOperation(doc);
    await write(doc, 'C.', { operations: [operationContent(op, 'B.', 'C.')] });
    expect((await core.getDoc(fx.ctx, doc.ref)).updatedByActorId).toBe(fx.agentActorId);
    await core.renameDoc(fx.ctx, doc.ref, { title: 'New name' }, key());
    expect((await core.getDoc(fx.ctx, doc.ref)).updatedByActorId).toBe(fx.actorId);
    expect((await core.listDocs(fx.ctx, {})).items.find((item) => item.id === doc.docItemId)?.updatedByActorId).toBe(fx.actorId);
  });

  it('[core:doc-version-updated-by] the Brain version gives the Brain, a restore the person who restored, and a doc with no version keeps the rule of before', async () => {
    const { response: bare } = await core.createDoc(fx.ctx, { title: 'No version', location: { kind: 'space', id: fx.spaceId }, contentMd: 'A.' }, key());
    expect((await core.getDoc(fx.ctx, bare.ref)).updatedByActorId).toBe(fx.actorId);

    const doc = await newDoc('A.');
    const brain = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Brain' });
    await testDb.db.update(actors).set({ systemKey: 'brain' }).where(eq(actors.id, brain.id));
    const edit = await insertDocOperationRow(testDb.db, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, actorId: brain.id, kind: 'edit', contentMd: '', payload: { mode: 'replace_doc', contentMd: 'Brain.' }, key: `${randomUUID()}:1` });
    await write(doc, 'Brain.', { operations: [operationContent(DocOperationId.parse(edit.id), 'A.', 'Brain.')] });
    expect((await core.getDoc(fx.ctx, doc.ref)).updatedByActorId).toBe(brain.id);
    expect((await core.listDocs(fx.ctx, {})).items.find((item) => item.id === doc.docItemId)?.updatedByActorId).toBe(brain.id);

    const colleague = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Who restored' });
    const colleagueCtx = { workspaceId: fx.workspaceId, actorId: colleague.actor.id };
    const list = await core.listDocVersions(fx.ctx, doc.ref, {});
    const { response } = await core.restoreDocVersion(colleagueCtx, doc.ref, list.items.at(-1)?.id ?? '', { baseVersionId: list.current ?? '' }, key());
    await write(doc, 'A.', { operations: [operationContent(response.operationId, 'Brain.', 'A.')] });
    expect((await core.getDoc(fx.ctx, doc.ref)).updatedByActorId).toBe(colleague.actor.id);
  });
});
