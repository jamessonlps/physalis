import { ActorId, DocId, DocOperationId, DocVersionId, WorkspaceId } from '@physalis/contracts';
import { actors, docOperations, docs, docVersionAuthors, docVersions, items } from '@physalis/db';
import {
  collabStoreInput,
  createAgentActor,
  createCoreFixture,
  createUserActor,
  grantAgentSession,
  holdLock,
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
import { and, asc, eq, sql } from 'drizzle-orm';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CollabDocKey, CollabOperationContent, CollabStore } from '../domain/collab.ts';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';
import { createCollabStore } from './collab-store.ts';

let testDb: TestDb;
let core: ApiCore;
let store: CollabStore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
  store = createCollabStore(testDb.db);
});

afterAll(async () => {
  await store.close();
  await testDb.dispose();
});

let sessionId: string | undefined;

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the versions');
  sessionId = undefined;
});

const CURRENT = 2;

async function newDoc(contentMd = 'First.\n\nSecond.'): Promise<CollabDocKey> {
  const { response } = await core.createDoc(fx.ctx, { title: 'Doc with history', location: { kind: 'space', id: fx.spaceId }, contentMd }, `doc-${randomUUID()}`);
  return { workspaceId: WorkspaceId.parse(fx.workspaceId), docItemId: response.id };
}

async function baseline(doc: CollabDocKey, markdown: string) {
  return store.storeBaseline({ ...doc, ...versionContent(markdown), schemaVersion: CURRENT, serializerVersion: TEST_SERIALIZER_VERSION });
}

function write(doc: CollabDocKey, markdown: string, fields: { authors?: string[]; operations?: CollabOperationContent[]; schemaVersion?: number; state?: Uint8Array } = {}) {
  return store.store(
    collabStoreInput({
      ...doc,
      state: fields.state ?? new Uint8Array(randomBytes(16)),
      projectionMd: markdown,
      appliedOperationIds: (fields.operations ?? []).map((content) => content.operationId),
      schemaVersion: fields.schemaVersion ?? CURRENT,
      authors: (fields.authors ?? []).map((id) => ActorId.parse(id)),
      ...(fields.operations === undefined ? {} : { operationContents: fields.operations }),
    }),
  );
}

async function versions(doc: CollabDocKey) {
  const rows = await testDb.db
    .select({
      id: docVersions.id,
      seq: docVersions.seq,
      via: docVersions.via,
      operationId: docVersions.operationId,
      restoredFromVersionId: docVersions.restoredFromVersionId,
      projectionMd: docVersions.projectionMd,
      summary: docVersions.summary,
      itemRevision: docVersions.itemRevision,
      createdAt: docVersions.createdAt,
      updatedAt: docVersions.updatedAt,
    })
    .from(docVersions)
    .where(and(eq(docVersions.workspaceId, doc.workspaceId), eq(docVersions.docItemId, doc.docItemId)))
    .orderBy(asc(docVersions.seq));
  const authors = await testDb.db.select({ versionId: docVersionAuthors.versionId, actorId: docVersionAuthors.actorId }).from(docVersionAuthors);
  return rows.map((row) => ({ ...row, authors: authors.filter((author) => author.versionId === row.id).map((author) => author.actorId).sort() }));
}

async function operation(doc: CollabDocKey, kind: 'mcp' | 'brain' | 'restore' = 'mcp', payload: Record<string, unknown> = {}): Promise<DocOperationId> {
  if (kind === 'brain') {
    const brain = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Brain' });
    await testDb.db.update(actors).set({ systemKey: 'brain' }).where(eq(actors.id, brain.id));
    const row = await insertDocOperationRow(testDb.db, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, actorId: brain.id, kind: 'edit', contentMd: '', payload: { mode: 'replace_doc', contentMd: 'x' }, key: `${randomUUID()}:1` });
    return DocOperationId.parse(row.id);
  }
  if (kind === 'restore') {
    const row = await insertDocOperationRow(testDb.db, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, actorId: fx.actorId, kind: 'restore', contentMd: '', payload });
    return DocOperationId.parse(row.id);
  }
  sessionId ??= (await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId })).sessionId;
  const row = await insertDocOperationRow(testDb.db, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, actorId: fx.agentActorId, sessionId });
  return DocOperationId.parse(row.id);
}

async function rowWaiters(): Promise<number> {
  return (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple'));
}

async function itemRevision(doc: CollabDocKey): Promise<number> {
  const [row] = await testDb.db.select({ revision: items.revision }).from(items).where(eq(items.id, doc.docItemId));
  return row?.revision ?? 0;
}

describe('[core:doc-version-capture] the versions are written by the collab write', () => {
  it('[core:doc-version-capture] the person typing after the baseline becomes an editor version with the author, in the write transaction', async () => {
    const doc = await newDoc();
    expect(await baseline(doc, 'First.\n\nSecond.')).toBe('created');
    const result = await write(doc, 'First.\n\nSecond, edited.', { authors: [fx.actorId] });
    expect(result).toEqual({ kind: 'stored', revision: 2, changed: true });
    const [first, second] = await versions(doc);
    expect(first).toMatchObject({ seq: 1, via: 'baseline', operationId: null, authors: [fx.actorId], summary: { added: 2, removed: 0, changed: 0 } });
    expect(second).toMatchObject({ seq: 2, via: 'editor', operationId: null, authors: [fx.actorId], itemRevision: 2, summary: { added: 0, removed: 0, changed: 1 } });
    expect(second?.projectionMd).toBe('First.\n\nSecond, edited.');
  });

  it('[core:doc-version-capture] the operations of the MCP, the Brain and a restore get their via, operation, author and restored version; the content is the callback one', async () => {
    const doc = await newDoc();
    await baseline(doc, 'A.\n\nB.');
    const mcp = await operation(doc, 'mcp');
    await write(doc, 'A.\n\nB.\n\nTyped afterwards.', { operations: [operationContent(mcp, 'A.\n\nB.', 'A.')] , authors: [fx.actorId] });
    const brain = await operation(doc, 'brain');
    await write(doc, 'Brain.', { operations: [operationContent(brain, 'A.\n\nB.\n\nTyped afterwards.', 'Brain.')] });
    const [base] = await versions(doc);
    const restore = await operation(doc, 'restore', { versionId: base?.id });
    await write(doc, 'A.\n\nB.', { operations: [operationContent(restore, 'Brain.', 'A.\n\nB.')] });
    const rows = await versions(doc);
    expect(rows.map((row) => row.via)).toEqual(['baseline', 'mcp', 'editor', 'brain', 'restore']);
    expect(rows[1]).toMatchObject({ operationId: mcp, authors: [fx.agentActorId], projectionMd: 'A.', summary: { added: 0, removed: 1, changed: 0 } });
    expect(rows[2]).toMatchObject({ projectionMd: 'A.\n\nB.\n\nTyped afterwards.', authors: [fx.actorId] });
    expect(rows[3]).toMatchObject({ operationId: brain, projectionMd: 'Brain.' });
    expect(rows[3]?.authors).toHaveLength(1);
    expect(rows[4]).toMatchObject({ operationId: restore, restoredFromVersionId: base?.id, authors: [fx.actorId] });
  });

  it('[core:doc-version-capture] the pending typing before an operation becomes an editor version with its authors, before the agent version', async () => {
    const doc = await newDoc();
    await baseline(doc, 'A.');
    const other = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Another person' });
    const mcp = await operation(doc);
    await write(doc, 'A.\n\nFrom the person.', { operations: [operationContent(mcp, 'A.\n\nFrom the person.', 'A.\n\nFrom the person.\n\nFrom the agent.', [ActorId.parse(other.actor.id)])] });
    const rows = await versions(doc);
    expect(rows.map((row) => [row.via, row.projectionMd])).toEqual([
      ['baseline', 'A.'],
      ['editor', 'A.\n\nFrom the person.'],
      ['mcp', 'A.\n\nFrom the person.\n\nFrom the agent.'],
      ['editor', 'A.\n\nFrom the person.'],
    ]);
    expect(rows[1]?.authors).toEqual([other.actor.id]);
  });

  it('[core:doc-version-capture] two operations in one write: intermediate contents, seq in order and the revision of the write on each', async () => {
    const doc = await newDoc();
    await baseline(doc, 'A.');
    const first = await operation(doc);
    const second = await operation(doc);
    const result = await write(doc, 'A.\n\nB.\n\nC.', { operations: [operationContent(first, 'A.', 'A.\n\nB.'), operationContent(second, 'A.\n\nB.', 'A.\n\nB.\n\nC.')] });
    const rows = await versions(doc);
    expect(rows.map((row) => [row.seq, row.via, row.operationId, row.projectionMd])).toEqual([
      [1, 'baseline', null, 'A.'],
      [2, 'mcp', first, 'A.\n\nB.'],
      [3, 'mcp', second, 'A.\n\nB.\n\nC.'],
    ]);
    expect(rows.slice(1).map((row) => row.itemRevision)).toEqual([result.kind === 'stored' ? result.revision : 0, await itemRevision(doc)]);
  });

  it('[core:doc-version-capture] an operation without effect makes no version but is marked applied; repeating the write or a failed or pending one makes none', async () => {
    const doc = await newDoc();
    await baseline(doc, 'A.');
    const noop = await operation(doc);
    await write(doc, 'A.', { operations: [operationContent(noop, 'A.', 'A.')] });
    const [noopRow] = await testDb.db.select({ appliedAt: docOperations.appliedAt }).from(docOperations).where(eq(docOperations.id, noop));
    expect(noopRow?.appliedAt).not.toBeNull();
    const applied = await operation(doc);
    const content = operationContent(applied, 'A.', 'A.\n\nB.');
    await write(doc, 'A.\n\nB.', { operations: [content] });
    await write(doc, 'A.\n\nB.\n\nC.', { operations: [content] });
    const failed = await operation(doc);
    await testDb.db.update(docOperations).set({ errorCode: 'too_big' }).where(eq(docOperations.id, failed));
    await write(doc, 'D.', { operations: [operationContent(failed, 'A.\n\nB.\n\nC.', 'D.')] });
    const rows = await versions(doc);
    expect(rows.map((row) => [row.via, row.operationId])).toEqual([
      ['baseline', null],
      ['mcp', applied],
      ['editor', null],
    ]);
    expect(rows.at(-1)?.projectionMd).toBe('D.');
    expect(rows.filter((row) => row.operationId === failed)).toEqual([]);
  });

  it("[core:doc-version-capture] another doc's operation is never linked, and a restore of another doc's version is dropped by the SAVEPOINT while the text is written", async () => {
    const doc = await newDoc();
    const other = await newDoc('Other.');
    await baseline(doc, 'A.');
    await baseline(other, 'Other.');
    const foreign = await operation(other);
    await write(doc, 'A.\n\nB.', { operations: [operationContent(foreign, 'A.', 'A.\n\nB.')] });
    expect((await versions(doc)).map((row) => row.via)).toEqual(['baseline', 'editor']);
    const [otherBase] = await versions(other);
    const restore = await operation(doc, 'restore', { versionId: otherBase?.id });
    const before = await itemRevision(doc);
    const result = await write(doc, 'Other.', { operations: [operationContent(restore, 'A.\n\nB.', 'Other.')] });
    expect(result).toEqual({ kind: 'stored', revision: before + 1, changed: true });
    expect((await versions(doc)).map((row) => row.via)).toEqual(['baseline', 'editor']);
    const [operationRow] = await testDb.db.select({ appliedAt: docOperations.appliedAt }).from(docOperations).where(eq(docOperations.id, restore));
    expect(operationRow?.appliedAt).not.toBeNull();
    const missing = await operation(doc, 'restore', { versionId: randomUUID() });
    await write(doc, 'One more.', { operations: [operationContent(missing, 'Other.', 'One more.')] });
    expect(await itemRevision(doc)).toBe(before + 2);
    expect((await versions(doc)).map((row) => row.via)).toEqual(['baseline', 'editor']);
    await write(doc, 'Finally.', { authors: [fx.actorId] });
    expect((await versions(doc)).at(-1)).toMatchObject({ via: 'editor', projectionMd: 'Finally.' });
  });

  it('[core:doc-version-capture] a write without change and a schema upgrade make no version; a change only of structure does', async () => {
    const doc = await newDoc();
    await baseline(doc, 'A.');
    const state = new Uint8Array(randomBytes(16));
    await write(doc, 'A.', { state, authors: [fx.actorId] });
    await write(doc, 'A.', { state, authors: [fx.actorId] });
    expect((await versions(doc)).map((row) => row.via)).toEqual(['baseline']);
    await write(doc, 'A.', { schemaVersion: CURRENT + 1 });
    expect((await versions(doc)).map((row) => row.via)).toEqual(['baseline']);
    const content = versionContent('A.');
    const checked = { ...content, digest: content.digest.map((block) => ({ ...block, fingerprint: 'abcdefabcdefabcd' })) };
    await store.store({ ...doc, state: new Uint8Array(randomBytes(16)), projectionMd: 'A.', appliedOperationIds: [], schemaVersion: CURRENT, blocks: checked.blocks, digest: checked.digest, serializerVersion: TEST_SERIALIZER_VERSION, authors: [ActorId.parse(fx.actorId)], operationContents: [] });
    expect((await versions(doc)).map((row) => row.via)).toEqual(['baseline', 'editor']);
  });

  it('[core:doc-version-capture] an input out of shape is refused before the transaction, and a failure outside the SAVEPOINT leaves neither text nor version', async () => {
    const doc = await newDoc();
    await baseline(doc, 'A.');
    const valid = collabStoreInput({ ...doc, state: new Uint8Array(randomBytes(8)), projectionMd: 'B.', appliedOperationIds: [], schemaVersion: CURRENT });
    await expect(store.store({ ...valid, digest: [] })).rejects.toThrow();
    await expect(store.store({ ...valid, digest: [{ id: null, fingerprint: 'XYZ', markdown: 'B.' }] })).rejects.toThrow();
    const mcp = await operation(doc);
    await expect(store.store({ ...valid, appliedOperationIds: [mcp], operationContents: [] })).rejects.toThrow();
    const revision = await itemRevision(doc);
    await testDb.db.update(items).set({ revision: 2_147_483_647 }).where(eq(items.id, doc.docItemId));
    await expect(write(doc, 'C.', { authors: [fx.actorId] })).rejects.toBeInstanceOf(PersistenceError);
    await testDb.db.update(items).set({ revision }).where(eq(items.id, doc.docItemId));
    expect((await versions(doc)).map((row) => row.via)).toEqual(['baseline']);
  });
});

describe('[core:doc-version-window] the person editor window', () => {
  it('[core:doc-version-window] two writes absorb, a third after the window opens another; two people add up', async () => {
    const doc = await newDoc();
    await baseline(doc, 'A.');
    const other = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Coworker' });
    await write(doc, 'A.\n\nB.', { authors: [fx.actorId] });
    await write(doc, 'A.\n\nB.\n\nC.', { authors: [other.actor.id] });
    let rows = await versions(doc);
    expect(rows.map((row) => row.via)).toEqual(['baseline', 'editor']);
    expect(rows[1]).toMatchObject({ projectionMd: 'A.\n\nB.\n\nC.', summary: { added: 2, removed: 0, changed: 0 } });
    expect(rows[1]?.authors).toEqual([fx.actorId, other.actor.id].sort());
    expect(rows[1]?.updatedAt.getTime()).toBeGreaterThanOrEqual(rows[1]?.createdAt.getTime() ?? 0);
    await testDb.db.update(docVersions).set({ createdAt: sql`now() - interval '11 minutes'`, updatedAt: sql`now() - interval '11 minutes'` }).where(eq(docVersions.id, rows[1]?.id ?? ''));
    await write(doc, 'A.\n\nB.\n\nC.\n\nD.', { authors: [fx.actorId] });
    rows = await versions(doc);
    expect(rows.map((row) => row.via)).toEqual(['baseline', 'editor', 'editor']);
    expect(rows[2]?.authors).toEqual([fx.actorId]);
    await write(doc, 'No author.');
    rows = await versions(doc);
    expect(rows).toHaveLength(3);
    expect(rows[2]).toMatchObject({ projectionMd: 'No author.', authors: [fx.actorId] });
  });

  it('[core:doc-version-window] an operation in the middle closes the window: the editor version before it no longer absorbs', async () => {
    const doc = await newDoc();
    await baseline(doc, 'A.');
    await write(doc, 'A.\n\nB.', { authors: [fx.actorId] });
    const mcp = await operation(doc);
    await write(doc, 'A.\n\nB.\n\nAgent.', { operations: [operationContent(mcp, 'A.\n\nB.', 'A.\n\nB.\n\nAgent.')] });
    await write(doc, 'A.\n\nB.\n\nAgent.\n\nPerson.', { authors: [fx.actorId] });
    expect((await versions(doc)).map((row) => row.via)).toEqual(['baseline', 'editor', 'mcp', 'editor']);
  });

  it('[core:doc-version-window] only the last version absorbs, and only an editor one: a baseline does not', async () => {
    const doc = await newDoc();
    await baseline(doc, 'A.');
    await write(doc, 'B.', { authors: [fx.actorId] });
    await write(doc, 'C.', { authors: [fx.actorId] });
    expect((await versions(doc)).map((row) => [row.via, row.projectionMd])).toEqual([
      ['baseline', 'A.'],
      ['editor', 'C.'],
    ]);
  });
});

describe('[core:doc-version-baseline] the first version of a doc', () => {
  it('[core:doc-version-baseline] the baseline has the creator as author; repeating it, also in parallel, writes one; the load says whether there are versions', async () => {
    const doc = await newDoc();
    expect(await store.load(doc)).toMatchObject({ hasVersions: false });
    const results = await Promise.all([baseline(doc, 'A.'), baseline(doc, 'A.'), baseline(doc, 'A.')]);
    expect([...results].sort()).toEqual(['created', 'exists', 'exists']);
    expect(await baseline(doc, 'A.')).toBe('exists');
    const rows = await versions(doc);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ via: 'baseline', seq: 1, authors: [fx.actorId], itemRevision: await itemRevision(doc) });
    expect(await store.load(doc)).toMatchObject({ hasVersions: true });
  });

  it('[core:doc-version-baseline] an empty doc gets one too; a doc that does not exist or is archived gets none', async () => {
    const empty = await newDoc('');
    expect(await baseline(empty, '')).toBe('created');
    expect(await versions(empty)).toMatchObject([{ via: 'baseline', projectionMd: '', summary: { added: 0, removed: 0, changed: 0 } }]);
    expect(await baseline({ workspaceId: empty.workspaceId, docItemId: DocId.parse(randomUUID()) }, 'A.')).toBe('not_found');
    const archived = await newDoc();
    await core.archiveDoc(fx.ctx, archived.docItemId, `archive-${randomUUID()}`);
    expect(await baseline(archived, 'A.')).toBe('not_found');
    await expect(store.storeBaseline({ ...empty, ...versionContent('A.'), digest: [], schemaVersion: CURRENT, serializerVersion: 2 })).rejects.toThrow();
  });

  it('[core:doc-version-baseline] a doc created by the agent and edited before anyone opened it: the baseline is the version before the agent one', async () => {
    const doc = await newDoc('Paragraph the agent deletes.\n\nStays.');
    await baseline(doc, 'Paragraph the agent deletes.\n\nStays.');
    const mcp = await operation(doc);
    await write(doc, 'Stays.', { operations: [operationContent(mcp, 'Paragraph the agent deletes.\n\nStays.', 'Stays.')] });
    const rows = await versions(doc);
    expect(rows.map((row) => [row.via, row.projectionMd])).toEqual([
      ['baseline', 'Paragraph the agent deletes.\n\nStays.'],
      ['mcp', 'Stays.'],
    ]);
  });

  it('[core:doc-version-baseline] on a doc without versions, the schema upgrade write before the baseline makes none, and the baseline still comes first', async () => {
    const doc = await newDoc();
    await write(doc, 'A.');
    expect(await versions(doc)).toEqual([]);
    expect(await baseline(doc, 'A.')).toBe('created');
    const bare = await newDoc();
    await write(bare, 'B.', { authors: [fx.actorId] });
    await write(bare, 'C.', { authors: [fx.actorId] });
    expect(await versions(bare)).toMatchObject([{ via: 'editor', projectionMd: 'C.', summary: { added: 1, removed: 0, changed: 0 } }]);
  });
});

describe('[core:doc-version-purge] the purge of a doc erases its history', () => {
  it('[core:doc-version-purge] archive and trash keep the versions; restoring brings the history back; deleting for good erases versions and authors', async () => {
    const doc = await newDoc();
    await baseline(doc, 'A.');
    await write(doc, 'B.', { authors: [fx.actorId] });
    await core.archiveDoc(fx.ctx, doc.docItemId, `a-${randomUUID()}`);
    expect(await versions(doc)).toHaveLength(2);
    await core.restoreDoc(fx.ctx, doc.docItemId, `r-${randomUUID()}`);
    await core.deleteDoc(fx.ctx, doc.docItemId, `d-${randomUUID()}`);
    expect(await versions(doc)).toHaveLength(2);
    await core.restoreDocFromTrash(fx.ctx, doc.docItemId, `t-${randomUUID()}`);
    expect((await core.listDocVersions(fx.ctx, doc.docItemId, {})).items).toHaveLength(2);
    await core.deleteDoc(fx.ctx, doc.docItemId, `d2-${randomUUID()}`);
    const ids = (await versions(doc)).map((row) => row.id);
    await core.purgeTrashedDoc(fx.ctx, doc.docItemId, `p-${randomUUID()}`);
    expect(await versions(doc)).toEqual([]);
    const authors = await testDb.db.select().from(docVersionAuthors).where(eq(docVersionAuthors.workspaceId, fx.workspaceId));
    expect(authors.filter((author) => ids.includes(author.versionId))).toEqual([]);
    const [gone] = await testDb.db.select().from(docs).where(eq(docs.itemId, doc.docItemId));
    expect(gone).toBeUndefined();
  });
});

describe('[core:doc-version-concurrency] the version writes under the item row lock', () => {
  it('[core:doc-version-concurrency] two writes of the same doc, in both orders: one after the other, never two open editor versions', async () => {
    const doc = await newDoc();
    await baseline(doc, 'A.');
    const held = await holdLock(testDb.db, (tx) => tx.select().from(items).where(eq(items.id, doc.docItemId)).for('no key update'));
    const first = write(doc, 'B.', { authors: [fx.actorId] });
    const second = write(doc, 'C.', { authors: [fx.actorId] });
    await waitFor(async () => (await rowWaiters()) >= 2, { timeoutMs: 10_000, description: 'the writes wait for the item row' });
    await held.release();
    await Promise.all([first, second]);
    const rows = await versions(doc);
    expect(rows.map((row) => row.via)).toEqual(['baseline', 'editor']);
  });

  it('[core:doc-version-concurrency] the baseline against the first write: whoever locks first, the baseline is never second', async () => {
    const doc = await newDoc();
    const held = await holdLock(testDb.db, (tx) => tx.select().from(items).where(eq(items.id, doc.docItemId)).for('no key update'));
    const firstBaseline = baseline(doc, 'A.');
    await waitFor(async () => (await rowWaiters()) >= 1, { timeoutMs: 10_000, description: 'the writes wait for the item row' });
    const firstWrite = write(doc, 'B.', { authors: [fx.actorId] });
    await waitFor(async () => (await rowWaiters()) >= 2, { timeoutMs: 10_000, description: 'the writes wait for the item row' });
    await held.release();
    expect(await firstBaseline).toBe('created');
    await firstWrite;
    expect((await versions(doc)).map((row) => row.via)).toEqual(['baseline', 'editor']);
  });

  it('[core:doc-version-concurrency] the purge against a write: purge first, the write is not_found; write first, the purge waits and erases everything', async () => {
    const purgedFirst = await newDoc();
    await baseline(purgedFirst, 'A.');
    await core.deleteDoc(fx.ctx, purgedFirst.docItemId, `d-${randomUUID()}`);
    await core.purgeTrashedDoc(fx.ctx, purgedFirst.docItemId, `p-${randomUUID()}`);
    expect(await write(purgedFirst, 'B.', { authors: [fx.actorId] })).toEqual({ kind: 'not_found' });

    const writtenFirst = await newDoc();
    await baseline(writtenFirst, 'A.');
    await core.deleteDoc(fx.ctx, writtenFirst.docItemId, `d-${randomUUID()}`);
    const held = await holdLock(testDb.db, (tx) => tx.select().from(items).where(eq(items.id, writtenFirst.docItemId)).for('no key update'));
    const purge = core.purgeTrashedDoc(fx.ctx, writtenFirst.docItemId, `p-${randomUUID()}`);
    await waitFor(async () => (await rowWaiters()) >= 1, { timeoutMs: 10_000, description: 'the writes wait for the item row' });
    await held.release();
    await purge;
    expect(await versions(writtenFirst)).toEqual([]);
  });
});

describe('[core:doc-version-capture] what the collab reads to apply a restore', () => {
  it('[core:doc-version-capture] the pending restore comes with its payload; a restore and an undo out of shape come as unsupported; the version read brings blocks and schema', async () => {
    const doc = await newDoc();
    await baseline(doc, 'A.');
    const [base] = await versions(doc);
    const payload = { versionId: base?.id, baseVersionId: base?.id, baseContentHash: 'a'.repeat(64), hunks: null };
    const restore = await operation(doc, 'restore', payload);
    const broken = await operation(doc, 'restore', { versionId: 'x' });
    const undo = await insertDocOperationRow(testDb.db, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, actorId: fx.actorId, kind: 'undo', contentMd: '', payload: {} });
    expect(await store.pendingOperations(doc)).toEqual([
      { id: restore, actorId: fx.actorId, kind: 'restore', payload },
      { id: broken, kind: 'unsupported' },
      { id: undo.id, kind: 'unsupported' },
    ]);
    const content = versionContent('A.');
    expect(await store.readVersion({ ...doc, versionId: DocVersionId.parse(base?.id) })).toEqual({ blocks: content.blocks, digest: content.digest, schemaVersion: CURRENT });
    expect(await store.readVersion({ ...doc, versionId: DocVersionId.parse(randomUUID()) })).toBeNull();
  });
});
