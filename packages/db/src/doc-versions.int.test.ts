import { createContentScope, expectPostgresRefusal, insertDocRow, openTestDb, PG_ERROR, type ContentScope, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { docOperations, docs, docVersionAuthors, docVersions, items } from './schema/index.ts';

let testDb: TestDb;
let a: ContentScope;
let b: ContentScope;

beforeAll(async () => {
  testDb = await openTestDb();
  a = await createContentScope(testDb.db);
  b = await createContentScope(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

const { checkViolation: check, uniqueViolation: unique, foreignKeyViolation: fk } = PG_ERROR;
const db = () => testDb.db;
const HASH = 'a'.repeat(64);
const MIB = 1024 * 1024;

async function newDoc(scope: ContentScope = a): Promise<string> {
  const { item } = await insertDocRow(db(), { workspaceId: scope.workspaceId, authorActorId: scope.actorId, spaceId: scope.spaceId });
  return item.id;
}

async function newOperation(docItemId: string, scope: ContentScope = a, kind: 'append' | 'restore' = 'append'): Promise<string> {
  const [row] = await db()
    .insert(docOperations)
    .values(
      kind === 'append'
        ? { workspaceId: scope.workspaceId, docItemId, actorId: scope.agentId, kind, key: randomUUID(), contentMd: 'Text' }
        : { workspaceId: scope.workspaceId, docItemId, actorId: scope.actorId, kind, key: randomUUID(), contentMd: '', payload: { versionId: randomUUID() } },
    )
    .returning({ id: docOperations.id });
  return String(row?.id);
}

type VersionInsert = typeof docVersions.$inferInsert;

function version(docItemId: string, overrides: Partial<VersionInsert> = {}, scope: ContentScope = a) {
  return db()
    .insert(docVersions)
    .values({
      workspaceId: scope.workspaceId,
      docItemId,
      seq: 1,
      via: 'baseline',
      projectionMd: 'Text',
      blocksJson: [],
      blockDigest: [],
      contentHash: HASH,
      summary: { added: 0, removed: 0, changed: 0 },
      schemaVersion: 2,
      serializerVersion: 2,
      itemRevision: 1,
      ...overrides,
    })
    .returning({ id: docVersions.id });
}

async function versionId(docItemId: string, overrides: Partial<VersionInsert> = {}, scope: ContentScope = a): Promise<string> {
  const [row] = await version(docItemId, overrides, scope);
  return String(row?.id);
}

describe('[db:doc-versions] the version history tables', () => {
  it('[db:doc-versions] each via goes in with the operation it requires, and undo with an operation too (no migration for it later)', async () => {
    const doc = await newDoc();
    await versionId(doc, { seq: 1, via: 'baseline' });
    await versionId(doc, { seq: 2, via: 'editor' });
    await versionId(doc, { seq: 3, via: 'mcp', operationId: await newOperation(doc) });
    await versionId(doc, { seq: 4, via: 'brain', operationId: await newOperation(doc) });
    await versionId(doc, { seq: 5, via: 'undo', operationId: await newOperation(doc) });
    const source = await versionId(doc, { seq: 6, via: 'editor' });
    await versionId(doc, { seq: 7, via: 'restore', operationId: await newOperation(doc, a, 'restore'), restoredFromVersionId: source });
    const rows = await db().select({ via: docVersions.via }).from(docVersions).where(eq(docVersions.docItemId, doc)).orderBy(docVersions.seq);
    expect(rows.map((row) => row.via)).toEqual(['baseline', 'editor', 'mcp', 'brain', 'undo', 'editor', 'restore']);
  });

  it('[db:doc-versions] every check refuses what is out of the rules', async () => {
    const doc = await newDoc();
    const source = await versionId(doc, { seq: 1 });
    await expectPostgresRefusal(version(doc, { seq: 2, via: 'web' }), { code: check, constraint: 'doc_versions_via_check' });
    await expectPostgresRefusal(version(doc, { seq: 2, via: 'mcp' }), { code: check, constraint: 'doc_versions_operation_check' });
    await expectPostgresRefusal(version(doc, { seq: 2, via: 'editor', operationId: await newOperation(doc) }), {
      code: check,
      constraint: 'doc_versions_operation_check',
    });
    await expectPostgresRefusal(version(doc, { seq: 2, via: 'editor', restoredFromVersionId: source }), {
      code: check,
      constraint: 'doc_versions_restored_from_check',
    });
    await expectPostgresRefusal(version(doc, { seq: 2, via: 'restore', operationId: await newOperation(doc, a, 'restore') }), {
      code: check,
      constraint: 'doc_versions_restored_from_check',
    });
    await expectPostgresRefusal(version(doc, { seq: 2, projectionMd: 'x'.repeat(MIB + 1) }), { code: check, constraint: 'doc_versions_projection_size_check' });
    await expectPostgresRefusal(version(doc, { seq: 2, contentHash: 'A'.repeat(64) }), { code: check, constraint: 'doc_versions_content_hash_check' });
    await expectPostgresRefusal(version(doc, { seq: 2, contentHash: 'a'.repeat(63) }), { code: check, constraint: 'doc_versions_content_hash_check' });
    await expectPostgresRefusal(version(doc, { seq: 0 }), { code: check, constraint: 'doc_versions_seq_check' });
    await expectPostgresRefusal(version(doc, { seq: 2, blocksJson: {} }), { code: check, constraint: 'doc_versions_json_check' });
    await expectPostgresRefusal(version(doc, { seq: 2, blockDigest: 'x' }), { code: check, constraint: 'doc_versions_json_check' });
    await expectPostgresRefusal(version(doc, { seq: 2, summary: [] }), { code: check, constraint: 'doc_versions_json_check' });
    await expectPostgresRefusal(version(doc, { seq: 2, schemaVersion: 0 }), { code: check, constraint: 'doc_versions_schema_version_check' });
    await expectPostgresRefusal(version(doc, { seq: 2, serializerVersion: 0 }), { code: check, constraint: 'doc_versions_serializer_version_check' });
    await expectPostgresRefusal(version(doc, { seq: 2, itemRevision: 0 }), { code: check, constraint: 'doc_versions_item_revision_check' });
    await expectPostgresRefusal(version(doc, { seq: 2, createdAt: new Date('2026-11-30T12:00:01Z'), updatedAt: new Date('2026-11-30T12:00:00Z') }), {
      code: check,
      constraint: 'doc_versions_updated_at_check',
    });
  });

  it('[db:doc-versions] the seq is unique per doc, and one operation has a single version', async () => {
    const doc = await newDoc();
    const other = await newDoc();
    await versionId(doc, { seq: 1 });
    await expectPostgresRefusal(version(doc, { seq: 1 }), { code: unique, constraint: 'doc_versions_doc_seq_unique' });
    await expect(versionId(other, { seq: 1 })).resolves.toBeDefined();
    const operation = await newOperation(doc);
    await versionId(doc, { seq: 2, via: 'mcp', operationId: operation });
    await expectPostgresRefusal(version(doc, { seq: 3, via: 'mcp', operationId: operation }), { code: unique, constraint: 'doc_versions_operation_unique' });
  });

  it('[db:doc-versions] every composite foreign key refuses another workspace', async () => {
    const doc = await newDoc();
    const docOfB = await newDoc(b);
    const operationOfB = await newOperation(docOfB, b);
    const versionOfB = await versionId(docOfB, {}, b);
    await expectPostgresRefusal(version(docOfB, { seq: 1 }), { code: fk, constraint: 'doc_versions_doc_fk' });
    await expectPostgresRefusal(version(doc, { seq: 1, via: 'mcp', operationId: operationOfB }), { code: fk, constraint: 'doc_versions_operation_fk' });
    await expectPostgresRefusal(version(doc, { seq: 1, via: 'restore', operationId: await newOperation(doc, a, 'restore'), restoredFromVersionId: versionOfB }), {
      code: fk,
      constraint: 'doc_versions_restored_from_fk',
    });
    const mine = await versionId(doc, { seq: 1 });
    await expectPostgresRefusal(db().insert(docVersionAuthors).values({ workspaceId: a.workspaceId, versionId: versionOfB, actorId: a.actorId }), {
      code: fk,
      constraint: 'doc_version_authors_version_fk',
    });
    await expectPostgresRefusal(db().insert(docVersionAuthors).values({ workspaceId: a.workspaceId, versionId: mine, actorId: b.actorId }), {
      code: fk,
      constraint: 'doc_version_authors_actor_fk',
    });
  });

  it('[db:doc-versions] the same author twice in a version is refused by the key, and the core checks what the database lets in', async () => {
    const doc = await newDoc();
    const other = await newDoc();
    const mine = await versionId(doc, { seq: 1 });
    await db().insert(docVersionAuthors).values({ workspaceId: a.workspaceId, versionId: mine, actorId: a.actorId });
    await expectPostgresRefusal(db().insert(docVersionAuthors).values({ workspaceId: a.workspaceId, versionId: mine, actorId: a.actorId }), {
      code: unique,
      constraint: 'doc_version_authors_pk',
    });
    await expect(db().insert(docVersionAuthors).values({ workspaceId: a.workspaceId, versionId: mine, actorId: a.agentId })).resolves.toBeDefined();
    const ofOther = await versionId(other, { seq: 1 });
    await expect(
      versionId(doc, { seq: 2, via: 'restore', operationId: await newOperation(doc, a, 'restore'), restoredFromVersionId: ofOther, summary: { added: 1 } }),
    ).resolves.toBeDefined();
  });

  it('[db:doc-versions] a doc with versions is not deleted before its versions (the purge deletes them first)', async () => {
    const doc = await newDoc();
    const mine = await versionId(doc, { seq: 1 });
    await db().insert(docVersionAuthors).values({ workspaceId: a.workspaceId, versionId: mine, actorId: a.actorId });
    await expectPostgresRefusal(db().delete(docs).where(eq(docs.itemId, doc)), { code: fk, constraint: 'doc_versions_doc_fk' });
    await expectPostgresRefusal(db().delete(docVersions).where(eq(docVersions.id, mine)), { code: fk, constraint: 'doc_version_authors_version_fk' });
    await db().delete(docVersionAuthors).where(eq(docVersionAuthors.versionId, mine));
    await db().delete(docVersions).where(eq(docVersions.id, mine));
    await db().delete(docs).where(eq(docs.itemId, doc));
    await db().delete(items).where(eq(items.id, doc));
    expect(await db().select().from(docVersions).where(eq(docVersions.docItemId, doc))).toEqual([]);
  });
});

describe('[db:doc-operation-restore-kind] the restore and undo operations', () => {
  it('[db:doc-operation-restore-kind] the enum is append, edit, restore and undo, and a restore needs an object payload', async () => {
    const result = await testDb.pool.query<{ value: string }>(`SELECT unnest(enum_range(NULL::doc_operation_kind))::text AS value`);
    expect(result.rows.map((row) => row.value)).toEqual(['append', 'edit', 'restore', 'undo']);
    const doc = await newDoc();
    await expect(newOperation(doc, a, 'restore')).resolves.toBeDefined();
    await expectPostgresRefusal(
      db().insert(docOperations).values({ workspaceId: a.workspaceId, docItemId: doc, actorId: a.actorId, kind: 'restore', key: randomUUID(), contentMd: '' }),
      { code: check, constraint: 'doc_operations_content_check' },
    );
    await expectPostgresRefusal(
      db().insert(docOperations).values({ workspaceId: a.workspaceId, docItemId: doc, actorId: a.actorId, kind: 'restore', key: randomUUID(), contentMd: '', payload: [] }),
      { code: check, constraint: 'doc_operations_content_check' },
    );
  });
});
