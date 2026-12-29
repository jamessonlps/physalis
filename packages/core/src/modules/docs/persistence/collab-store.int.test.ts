import { DOC_EDITOR_SCHEMA_VERSION, DOC_MAX_BYTES, DOC_STATE_MAX_BYTES, DocId, DocOperationId, WorkspaceId } from '@physalis/contracts';
import { authSessions, docOperations, docs, items } from '@physalis/db';
import {
  createCoreFixture,
  insertDocOperationRow,
  openPersonSession,
  openTestDb,
  removeWorkspaceMember,
  collabStoreInput,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CollabDocKey, CollabStore } from '../domain/collab.ts';
import type { ApiCore } from '../../../api-core.ts';
import { createCollabStore, openCollabStore } from './collab-store.ts';
import { createCore } from '../../../create-core.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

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

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the collab');
});

const NOW = () => new Date();

async function newDoc(contentMd = 'Initial text.', ctx: { workspaceId: string; actorId: string } = fx.ctx, spaceId = fx.spaceId): Promise<CollabDocKey> {
  const { response } = await core.createDoc(ctx, { title: 'Doc do collab', location: { kind: 'space', id: spaceId }, contentMd }, `doc-${randomUUID()}`);
  return { workspaceId: WorkspaceId.parse(ctx.workspaceId), docItemId: response.id };
}

async function row(doc: CollabDocKey) {
  const [found] = await testDb.db
    .select({
      revision: items.revision,
      updatedAt: items.updatedAt,
      ydoc: docs.ydoc,
      projectionMd: docs.projectionMd,
      blocksJson: docs.blocksJson,
      projectionRevision: docs.projectionRevision,
      serializerVersion: docs.serializerVersion,
      schemaVersion: docs.schemaVersion,
    })
    .from(items)
    .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .where(and(eq(items.workspaceId, doc.workspaceId), eq(items.id, doc.docItemId)));
  if (found === undefined) throw new Error('doc not found');
  return found;
}

async function operation(doc: CollabDocKey, fields: Partial<typeof docOperations.$inferInsert> = {}) {
  const inserted = await insertDocOperationRow(testDb.db, { workspaceId: doc.workspaceId, docItemId: doc.docItemId, actorId: fx.agentActorId, ...fields });
  return DocOperationId.parse(inserted.id);
}

async function operationState(id: string) {
  const [found] = await testDb.db.select({ appliedAt: docOperations.appliedAt, errorCode: docOperations.errorCode }).from(docOperations).where(eq(docOperations.id, id));
  return found;
}

const bytes = (...values: number[]) => new Uint8Array(values);
const CURRENT = DOC_EDITOR_SCHEMA_VERSION;

describe('[core:doc-collab-authorizes] collab authorization and load', () => {
  it('[core:doc-collab-authorizes] a valid session of a member opens the visible doc, and the load brings the projection, the schema and the revision without the binary', async () => {
    const doc = await newDoc('# Beginning');
    const { token } = await openPersonSession(testDb.db, fx.ctx);

    expect(await store.authorize({ ...doc, sessionToken: token, now: NOW() })).toEqual({ actorId: fx.actorId, schemaVersion: 1 });
    expect(await store.load(doc)).toEqual({ state: null, projectionMd: '# Beginning', schemaVersion: 1, revision: 1, hasVersions: false });
  });

  it('[core:doc-collab-authorizes] revoked session, expired session, invalid token, someone who left the workspace, another workspace, archived, deleted or nonexistent doc: the same refusal', async () => {
    const doc = await newDoc();
    const { token, userId } = await openPersonSession(testDb.db, fx.ctx);
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const otherDoc = await newDoc('Another', other.ctx, other.spaceId);
    const archived = await newDoc('Archived');
    const deleted = await newDoc('Deleted');
    await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, archived.docItemId));
    await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, deleted.docItemId));
    const authorize = (key: CollabDocKey, sessionToken = token, now = NOW()) => store.authorize({ ...key, sessionToken, now });

    expect(await authorize(otherDoc)).toBeNull();
    expect(await authorize({ workspaceId: otherDoc.workspaceId, docItemId: doc.docItemId })).toBeNull();
    expect(await authorize({ workspaceId: doc.workspaceId, docItemId: otherDoc.docItemId })).toBeNull();
    expect(await authorize(archived)).toBeNull();
    expect(await authorize(deleted)).toBeNull();
    expect(await authorize({ ...doc, docItemId: DocId.parse(randomUUID()) })).toBeNull();
    expect(await authorize(doc, 'not-a-token')).toBeNull();
    expect(await authorize(doc, token, new Date(Date.now() + 31 * 24 * 60 * 60 * 1000))).toBeNull();
    expect(await store.load(archived)).toBeNull();
    expect(await store.load(deleted)).toBeNull();
    expect(await store.load({ workspaceId: doc.workspaceId, docItemId: otherDoc.docItemId })).toBeNull();

    expect(await authorize(doc)).not.toBeNull();
    await testDb.db.update(authSessions).set({ revokedAt: sql`now()` }).where(eq(authSessions.userId, userId));
    expect(await authorize(doc)).toBeNull();

    const fresh = await openPersonSession(testDb.db, fx.ctx);
    expect(await authorize(doc, fresh.token)).not.toBeNull();
    await removeWorkspaceMember(testDb.db, fx.workspaceId, userId);
    expect(await authorize(doc, fresh.token)).toBeNull();
  });
});

describe('[core:doc-atomic-write] binary write', () => {
  it('[core:doc-atomic-write] writes the binary, raises the revision and updated_at and marks applied_at of the given operations, in one go', async () => {
    const doc = await newDoc();
    const first = await operation(doc);
    const second = await operation(doc);
    const before = await row(doc);

    const result = await store.store(collabStoreInput({ ...doc, state: bytes(1, 2, 3), projectionMd: 'Initial text.\n\nMore.', appliedOperationIds: [first], schemaVersion: CURRENT }));

    expect(result).toEqual({ kind: 'stored', revision: 2, changed: true });
    const after = await row(doc);
    expect(after.revision).toBe(2);
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    expect(after.ydoc && [...after.ydoc]).toEqual([1, 2, 3]);
    expect((await operationState(first))?.appliedAt).toBeInstanceOf(Date);
    expect(await operationState(second)).toEqual({ appliedAt: null, errorCode: null });
    expect(await store.load(doc)).toMatchObject({ state: bytes(1, 2, 3), revision: 2 });
  });

  it('[core:doc-atomic-write] the same binary does not raise the revision nor updated_at, but still marks the operations; the one already failed does not change', async () => {
    const doc = await newDoc();
    await store.store(collabStoreInput({ ...doc, state: bytes(9), projectionMd: 'x', appliedOperationIds: [], schemaVersion: CURRENT }));
    const before = await row(doc);
    const pending = await operation(doc);
    const failed = await operation(doc, { errorCode: 'too_big' });

    expect(await store.store(collabStoreInput({ ...doc, state: bytes(9), projectionMd: 'x', appliedOperationIds: [pending, failed], schemaVersion: CURRENT }))).toEqual({ kind: 'stored', revision: 2, changed: false });

    const after = await row(doc);
    expect(after.revision).toBe(2);
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect((await operationState(pending))?.appliedAt).toBeInstanceOf(Date);
    expect(await operationState(failed)).toEqual({ appliedAt: null, errorCode: 'too_big' });
  });

  it('[core:doc-atomic-write] a failure in the middle undoes everything: binary, revision and applied_at', async () => {
    const doc = await newDoc();
    const op = await operation(doc, { contentMd: 'failure-on-write' });
    await testDb.db.execute(sql`create function collab_store_fails() returns trigger language plpgsql as $$
      begin if new.content_md = 'failure-on-write' then raise exception 'forced failure'; end if; return new; end $$`);
    await testDb.db.execute(sql`create trigger collab_store_fails before update on doc_operations for each row execute function collab_store_fails()`);
    try {
      await expect(store.store(collabStoreInput({ ...doc, state: bytes(4, 5), projectionMd: 'y', appliedOperationIds: [op], schemaVersion: CURRENT }))).rejects.toBeInstanceOf(PersistenceError);
    } finally {
      await testDb.db.execute(sql`drop trigger collab_store_fails on doc_operations`);
      await testDb.db.execute(sql`drop function collab_store_fails()`);
    }
    expect(await row(doc)).toMatchObject({ revision: 1, ydoc: null });
    expect(await operationState(op)).toEqual({ appliedAt: null, errorCode: null });
  });

  it('[core:doc-atomic-write] a binary above 4 MiB or a projection above 1 MiB writes nothing; a doc that does not exist is not_found', async () => {
    const doc = await newDoc();
    const op = await operation(doc);

    expect(await store.store(collabStoreInput({ ...doc, state: new Uint8Array(DOC_STATE_MAX_BYTES + 1), projectionMd: 'x', appliedOperationIds: [op], schemaVersion: CURRENT }))).toEqual({ kind: 'too_big' });
    expect(await store.store(collabStoreInput({ ...doc, state: bytes(1), projectionMd: 'é'.repeat(DOC_MAX_BYTES / 2 + 1), appliedOperationIds: [op], schemaVersion: CURRENT }))).toEqual({ kind: 'too_big' });
    expect(await store.store(collabStoreInput({ ...doc, docItemId: DocId.parse(randomUUID()), state: bytes(1), projectionMd: 'x', appliedOperationIds: [], schemaVersion: CURRENT }))).toEqual({ kind: 'not_found' });

    expect(await row(doc)).toMatchObject({ revision: 1, ydoc: null });
    expect(await operationState(op)).toEqual({ appliedAt: null, errorCode: null });
  });

  it('[core:doc-atomic-write] materialize writes the missing binary without raising the revision and does not overwrite one that already exists', async () => {
    const doc = await newDoc();
    const before = await row(doc);

    await store.materialize({ ...doc, state: bytes(7, 7), schemaVersion: CURRENT });
    await store.materialize({ ...doc, state: bytes(8, 8), schemaVersion: CURRENT });

    const after = await row(doc);
    expect(after.ydoc && [...after.ydoc]).toEqual([7, 7]);
    expect(after.schemaVersion).toBe(CURRENT);
    expect(after.revision).toBe(1);
    expect(after.updatedAt).toEqual(before.updatedAt);
  });
});

describe('[core:doc-published-projection] published projection of the written binary', () => {
  it('[core:doc-published-projection] the projection enters with the revision of the binary and the serializer, and the read without the editor starts showing it', async () => {
    const doc = await newDoc('Before');
    const stored = await store.store(collabStoreInput({ ...doc, state: bytes(1), projectionMd: 'After', appliedOperationIds: [], schemaVersion: CURRENT }));
    expect(stored).toMatchObject({ revision: 2 });

    expect(await store.publishProjection({ ...doc, revision: 2, projectionMd: 'After', blocksJson: [{ type: 'p', children: [{ text: 'After' }] }], serializerVersion: 1 })).toBe(true);

    expect(await row(doc)).toMatchObject({
      projectionMd: 'After',
      blocksJson: [{ type: 'p', children: [{ text: 'After' }] }],
      projectionRevision: 2,
      serializerVersion: 1,
    });
    expect((await core.getDoc(fx.ctx, doc.docItemId)).contentMd).toBe('After');
  });

  it('[core:doc-published-projection] is monotonic: the same revision or an older one does not overwrite, nor when they arrive together', async () => {
    const doc = await newDoc('v1');
    for (const value of [2, 3, 4]) await store.store(collabStoreInput({ ...doc, state: bytes(value), projectionMd: `v${String(value)}`, appliedOperationIds: [], schemaVersion: CURRENT }));
    const publish = (revision: number) => store.publishProjection({ ...doc, revision, projectionMd: `v${String(revision)}`, blocksJson: [], serializerVersion: 1 });

    expect(await publish(3)).toBe(true);
    expect(await publish(3)).toBe(false);
    expect(await publish(2)).toBe(false);
    expect((await row(doc)).projectionMd).toBe('v3');

    const results = await Promise.all([publish(4), publish(2), publish(3)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await row(doc)).toMatchObject({ projectionMd: 'v4', projectionRevision: 4 });
  });

  it('[core:doc-published-projection] staleProjections lists the docs with binary and a late projection, and stops listing them after publishing', async () => {
    const behind = await newDoc('a');
    const upToDate = await newDoc('b');
    const withoutBinary = await newDoc('c');
    const archived = await newDoc('d');
    await store.store(collabStoreInput({ ...behind, state: bytes(1), projectionMd: 'a2', appliedOperationIds: [], schemaVersion: CURRENT }));
    await store.store(collabStoreInput({ ...upToDate, state: bytes(2), projectionMd: 'b2', appliedOperationIds: [], schemaVersion: CURRENT }));
    await store.publishProjection({ ...upToDate, revision: 2, projectionMd: 'b2', blocksJson: [], serializerVersion: 1 });
    await store.store(collabStoreInput({ ...archived, state: bytes(3), projectionMd: 'd2', appliedOperationIds: [], schemaVersion: CURRENT }));
    await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, archived.docItemId));

    const mine = (list: readonly CollabDocKey[]) => list.filter((key) => key.workspaceId === fx.workspaceId);
    expect(mine(await store.staleProjections())).toEqual([behind]);
    expect(mine(await store.staleProjections())).not.toContainEqual(withoutBinary);

    await store.publishProjection({ ...behind, revision: 2, projectionMd: 'a2', blocksJson: [], serializerVersion: 1 });
    expect(mine(await store.staleProjections())).toEqual([]);
  });

  it('[core:doc-published-projection] the pending ones come out in creation and id order, and failOperation only marks the pending one', async () => {
    const doc = await newDoc();
    const second = await operation(doc, { createdAt: new Date(Date.now() - 1000), contentMd: 'second' });
    const editOp = await operation(doc, {
      createdAt: new Date(Date.now() - 500),
      kind: 'edit',
      contentMd: '',
      payload: { mode: 'replace_text', edits: [{ oldText: 'first', newText: 'changed', replaceAll: false }] },
    });
    const first = await operation(doc, { createdAt: new Date(Date.now() - 2000), contentMd: 'first' });
    await operation(doc, { appliedAt: new Date(), contentMd: 'applied' });
    const failed = await operation(doc, { errorCode: 'too_big', contentMd: 'failed' });

    expect(await store.pendingOperations(doc)).toEqual([
      { id: first, actorId: fx.agentActorId, kind: 'append', contentMd: 'first' },
      { id: second, actorId: fx.agentActorId, kind: 'append', contentMd: 'second' },
      {
        id: editOp,
        actorId: fx.agentActorId,
        kind: 'edit',
        payload: { mode: 'replace_text', edits: [{ oldText: 'first', newText: 'changed', replaceAll: false }] },
      },
    ]);

    await store.failOperation({ ...doc, operationId: first, code: 'invalid_content' });
    await store.failOperation({ ...doc, operationId: failed, code: 'doc_not_found' });
    expect(await operationState(first)).toEqual({ appliedAt: null, errorCode: 'invalid_content' });
    expect(await operationState(failed)).toEqual({ appliedAt: null, errorCode: 'too_big' });
    expect((await store.pendingOperations(doc)).map((entry) => entry.id)).toEqual([second, editOp]);
  });

  it('[core:doc-published-projection] health answers with the database up and false with the pool closed', async () => {
    const opened = openCollabStore(testDb.connectionString);
    expect(await opened.health()).toBe(true);
    await opened.close();
    await opened.close();
    expect(await opened.health()).toBe(false);
    expect(await store.health()).toBe(true);
  });
});

describe('[core:schema-version-never-decreases] the schema version written with the binary', () => {
  async function docAt(schemaVersion: number): Promise<CollabDocKey> {
    const doc = await newDoc();
    await store.store(collabStoreInput({ ...doc, state: bytes(1), projectionMd: 'Initial text.', appliedOperationIds: [], schemaVersion }));
    return doc;
  }

  it('[core:schema-version-never-decreases] a store with a version lower than the one written does not lower it, even writing a new binary', async () => {
    const doc = await docAt(CURRENT + 1);
    expect(await row(doc)).toMatchObject({ schemaVersion: CURRENT + 1, revision: 2 });

    expect(await store.store(collabStoreInput({ ...doc, state: bytes(2), projectionMd: 'x', appliedOperationIds: [], schemaVersion: 1 }))).toEqual({ kind: 'stored', revision: 3, changed: true });
    const after = await row(doc);
    expect(after).toMatchObject({ schemaVersion: CURRENT + 1, revision: 3 });
    expect(after.ydoc && [...after.ydoc]).toEqual([2]);
    expect((await store.load(doc))?.schemaVersion).toBe(CURRENT + 1);
  });

  it('[core:schema-version-never-decreases] a higher version goes in with the binary, and also with the same binary, without raising the revision', async () => {
    const doc = await docAt(1);
    expect(await row(doc)).toMatchObject({ schemaVersion: 1, revision: 2 });
    const before = await row(doc);

    expect(await store.store(collabStoreInput({ ...doc, state: bytes(1), projectionMd: 'x', appliedOperationIds: [], schemaVersion: CURRENT }))).toEqual({ kind: 'stored', revision: 2, changed: false });
    expect(await row(doc)).toMatchObject({ schemaVersion: CURRENT, revision: 2, updatedAt: before.updatedAt });
    expect(await store.store(collabStoreInput({ ...doc, state: bytes(1), projectionMd: 'x', appliedOperationIds: [], schemaVersion: CURRENT }))).toEqual({ kind: 'stored', revision: 2, changed: false });
  });

  it('[core:schema-version-never-decreases] staleSchemas lists in batches, by workspace and id, the docs with a binary below the version, without the archived, deleted and binary-less ones', async () => {
    const olds = [await docAt(1), await docAt(1), await docAt(1)];
    await docAt(CURRENT);
    await newDoc('no binary');
    const archived = await docAt(1);
    const deleted = await docAt(1);
    await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, archived.docItemId));
    await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, deleted.docItemId));
    const expected = [...olds].sort((a, b) => a.docItemId.localeCompare(b.docItemId));

    const start: CollabDocKey = { workspaceId: WorkspaceId.parse(fx.workspaceId), docItemId: DocId.parse('00000000-0000-0000-0000-000000000000') };
    const mine = (list: readonly CollabDocKey[]) => list.filter((key) => key.workspaceId === fx.workspaceId);
    const first = await store.staleSchemas({ schemaVersion: CURRENT, after: start, limit: 2 });
    expect(first).toEqual(expected.slice(0, 2));
    const second = mine(await store.staleSchemas({ schemaVersion: CURRENT, after: first.at(-1) ?? null, limit: 2 }));
    expect(second).toEqual(expected.slice(2));
    expect(mine(await store.staleSchemas({ schemaVersion: 1, after: start, limit: 10 }))).toEqual([]);

    const all = await store.staleSchemas({ schemaVersion: CURRENT, after: null, limit: 1000 });
    expect(mine(all)).toEqual(expected);
    const before: CollabDocKey = { workspaceId: WorkspaceId.parse('00000000-0000-0000-0000-000000000000'), docItemId: DocId.parse('ffffffff-ffff-ffff-ffff-ffffffffffff') };
    expect(mine(await store.staleSchemas({ schemaVersion: CURRENT, after: before, limit: 1000 }))).toEqual(expected);
  });
});
