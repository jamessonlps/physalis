import {
  createAgentActor,
  createContentScope,
  expectPostgresRefusal,
  insertDocRow,
  insertFileRow,
  insertItemRow,
  openTestDb,
  PG_ERROR,
  createAttachment,
  type ContentScope,
  type TestDb,
} from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { docOperations, docs, files } from './schema/index.ts';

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

const check = PG_ERROR.checkViolation;
const unique = PG_ERROR.uniqueViolation;
const db = () => testDb.db;
const MIB = 1024 * 1024;

const newDoc = (overrides: Partial<Parameters<typeof insertDocRow>[1]> = {}) =>
  insertDocRow(db(), { workspaceId: a.workspaceId, authorActorId: a.actorId, spaceId: a.spaceId, ...overrides });

describe('docs', () => {
  it('a valid doc stores the schema defaults and the Yjs binary', async () => {
    const ydoc = Buffer.from([1, 2, 3, 250]);
    const { item, doc } = await newDoc({ ydoc, projectionMd: '# Title', blocksJson: [{ type: 'p' }] });
    expect(item.type).toBe('doc');
    expect(doc).toMatchObject({
      itemId: item.id,
      itemType: 'doc',
      spaceId: a.spaceId,
      projectionMd: '# Title',
      blocksJson: [{ type: 'p' }],
      projectionRevision: 1,
      serializerVersion: 1,
      schemaVersion: 1,
      tsv: '',
    });
    expect(doc.ydoc).toEqual(ydoc);
    const { doc: bare } = await newDoc({ folderId: a.folderId, spaceId: undefined });
    expect(bare).toMatchObject({ ydoc: null, projectionMd: '', blocksJson: null, folderId: a.folderId, spaceId: null });
  });

  it('[db:doc-exclusive-location] a doc with no location or with two is refused, and so is a doc whose type is not doc', async () => {
    const location = { code: check, constraint: 'docs_location_check' };
    await expectPostgresRefusal(newDoc({ spaceId: undefined }), location);
    await expectPostgresRefusal(newDoc({ folderId: a.folderId }), location);
    await expectPostgresRefusal(newDoc({ listId: a.listId }), location);
    await expectPostgresRefusal(newDoc({ spaceId: undefined, folderId: a.folderId, listId: a.listId }), location);
    await expectPostgresRefusal(newDoc({ spaceId: a.spaceId, folderId: a.folderId, listId: a.listId }), location);

    await expect(newDoc({ spaceId: a.spaceId })).resolves.toBeDefined();
    await expect(newDoc({ spaceId: undefined, folderId: a.folderId })).resolves.toBeDefined();
    await expect(newDoc({ spaceId: undefined, listId: a.listId })).resolves.toBeDefined();

    await expectPostgresRefusal(db().insert(docs).values({ workspaceId: a.workspaceId, itemId: a.taskId, itemType: 'task', spaceId: a.spaceId, position: 'a0' }), {
      code: check,
      constraint: 'docs_item_type_check',
    });
    await expectPostgresRefusal(db().insert(docs).values({ workspaceId: a.workspaceId, itemId: a.taskId, spaceId: a.spaceId, position: 'a0' }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'docs_item_fk',
    });
  });

  it('[db:doc-max-size] a projection above 1 MiB is refused, counted in bytes', async () => {
    const size = { code: check, constraint: 'docs_projection_size_check' };
    await expect(newDoc({ projectionMd: 'a'.repeat(MIB) })).resolves.toBeDefined();
    await expectPostgresRefusal(newDoc({ projectionMd: 'a'.repeat(MIB + 1) }), size);
    await expectPostgresRefusal(newDoc({ projectionMd: 'é'.repeat(MIB / 2 + 1) }), size);
    await expect(newDoc({ projectionMd: 'é'.repeat(MIB / 2) })).resolves.toBeDefined();
  });

  it('the versions of the projection and the serializer start at 1', async () => {
    await expectPostgresRefusal(newDoc({ projectionRevision: 0 }), { code: check, constraint: 'docs_projection_revision_check' });
    await expectPostgresRefusal(newDoc({ serializerVersion: 0 }), { code: check, constraint: 'docs_serializer_version_check' });
    await expectPostgresRefusal(newDoc({ schemaVersion: 0 }), { code: check, constraint: 'docs_schema_version_check' });
  });
});

describe('doc operations', () => {
  const operation = (overrides: Partial<typeof docOperations.$inferInsert> = {}) =>
    db()
      .insert(docOperations)
      .values({ workspaceId: a.workspaceId, docItemId: a.docId, actorId: a.agentId, kind: 'append', key: randomUUID(), contentMd: 'Text', ...overrides });

  it('[db:idempotent-doc-operation] [db:doc-operation-key-per-actor] a key repeated by the same actor on the doc is refused; another actor, another doc and another key get in, and applied_at together with error_code does not', async () => {
    await operation({ key: 'key-1' });

    await expectPostgresRefusal(operation({ key: 'key-1' }), { code: unique, constraint: 'doc_operations_doc_actor_key_unique' });
    const other = await createAgentActor(db(), { workspaceId: a.workspaceId, name: 'Another agent' });
    await expect(operation({ key: 'key-1', actorId: other.id })).resolves.toBeDefined();
    await expectPostgresRefusal(operation({ key: 'key-1', actorId: other.id }), { code: unique, constraint: 'doc_operations_doc_actor_key_unique' });
    const otherDoc = await newDoc();
    await expect(operation({ key: 'key-1', docItemId: otherDoc.item.id })).resolves.toBeDefined();
    await expect(operation({ key: 'key-2' })).resolves.toBeDefined();
    const constraints = await db().execute(
      sql`select conname, pg_get_constraintdef(oid) as def from pg_constraint where conrelid = 'doc_operations'::regclass and conname like 'doc_operations_doc%key_unique'`,
    );
    expect(constraints.rows).toEqual([
      { conname: 'doc_operations_doc_actor_key_unique', def: 'UNIQUE (workspace_id, doc_item_id, actor_id, key)' },
    ]);

    await expectPostgresRefusal(operation({ appliedAt: new Date(), errorCode: 'doc_conflict' }), {
      code: check,
      constraint: 'doc_operations_result_check',
    });
    await expect(operation({ appliedAt: new Date() })).resolves.toBeDefined();
    await expect(operation({ errorCode: 'doc_conflict' })).resolves.toBeDefined();
  });

  it('the content must be 1 byte to 1 MiB, the key and the code follow the format, and the trace id is hex', async () => {
    await expectPostgresRefusal(operation({ contentMd: '' }), { code: check, constraint: 'doc_operations_content_check' });
    await expectPostgresRefusal(operation({ contentMd: 'é'.repeat(MIB / 2 + 1) }), { code: check, constraint: 'doc_operations_content_check' });
    await expect(operation({ contentMd: 'a'.repeat(MIB) })).resolves.toBeDefined();
    await expectPostgresRefusal(operation({ key: '' }), { code: check, constraint: 'doc_operations_key_check' });
    await expectPostgresRefusal(operation({ errorCode: 'Error: connection' }), { code: check, constraint: 'doc_operations_error_code_check' });
    await expectPostgresRefusal(operation({ traceId: 'not-hex' }), { code: check, constraint: 'doc_operations_trace_check' });
    await expect(operation({ traceId: '0123456789abcdef0123456789abcdef' })).resolves.toBeDefined();
  });

  it('[db:doc-edit-operations] edit operations require empty content_md and a bounded JSON object payload; append operations refuse payload', async () => {
    const validPayload = { mode: 'replace_text', edits: [{ oldText: 'old', newText: 'new', replaceAll: false }] };
    await expect(operation({ kind: 'edit', contentMd: '', payload: validPayload })).resolves.toBeDefined();
    await expectPostgresRefusal(operation({ kind: 'append', contentMd: 'Text', payload: validPayload }), { code: check, constraint: 'doc_operations_content_check' });
    await expectPostgresRefusal(operation({ kind: 'edit', contentMd: 'not empty', payload: validPayload }), { code: check, constraint: 'doc_operations_content_check' });
    await expectPostgresRefusal(operation({ kind: 'edit', contentMd: '', payload: null }), { code: check, constraint: 'doc_operations_content_check' });
    await expectPostgresRefusal(operation({ kind: 'edit', contentMd: '', payload: ['array'] }), { code: check, constraint: 'doc_operations_content_check' });
    await expectPostgresRefusal(operation({ kind: 'edit', contentMd: '', payload: { big: 'a'.repeat(2 * MIB) } }), {
      code: check,
      constraint: 'doc_operations_content_check',
    });
  });
});

describe('files', () => {
  const newFile = (overrides: Partial<Parameters<typeof insertFileRow>[1]> = {}) =>
    insertFileRow(db(), { workspaceId: a.workspaceId, authorActorId: a.actorId, ...overrides });

  it('a new file starts pending, with no size or sha256', async () => {
    const { item, file } = await newFile({ title: 'contract.pdf' });
    expect(item).toMatchObject({ type: 'file', title: 'contract.pdf' });
    expect(file).toMatchObject({ itemId: item.id, itemType: 'file', state: 'pending', sizeBytes: null, sha256: null, availableAt: null });
  });

  it('[db:immutable-file-key] changing the storage_key is refused, and so is a repeated key', async () => {
    const first = await newFile({ storageKey: 'a/first' });

    await expectPostgresRefusal(db().update(files).set({ storageKey: 'a/another' }).where(eq(files.itemId, first.item.id)), {
      code: PG_ERROR.restrictViolation,
    });
    const [still] = await db().select().from(files).where(eq(files.itemId, first.item.id));
    expect(still?.storageKey).toBe('a/first');
    await db().update(files).set({ storageKey: 'a/first', mimeType: 'text/plain' }).where(eq(files.itemId, first.item.id));

    await expectPostgresRefusal(newFile({ storageKey: 'a/first' }), { code: unique, constraint: 'files_storage_key_unique' });
    await expectPostgresRefusal(insertFileRow(db(), { workspaceId: b.workspaceId, authorActorId: b.actorId, storageKey: 'a/first' }), {
      code: unique,
      constraint: 'files_storage_key_unique',
    });
    await expectPostgresRefusal(newFile({ storageKey: '' }), { code: check, constraint: 'files_storage_key_check' });
    await expectPostgresRefusal(newFile({ storageKey: 'x'.repeat(513) }), { code: check, constraint: 'files_storage_key_check' });
    await expect(newFile({ storageKey: 'x'.repeat(512) })).resolves.toBeDefined();
  });

  it('[db:file-state] available without a size or without a sha256 is refused, and so is a size above 25 MiB', async () => {
    const sha256 = 'ab'.repeat(32);
    const availableAt = new Date();
    const available = { state: 'available', sizeBytes: 1024, sha256, availableAt } as const;
    const state = { code: check, constraint: 'files_available_check' };

    await expectPostgresRefusal(newFile({ state: 'available' }), state);
    await expectPostgresRefusal(newFile({ ...available, sizeBytes: undefined }), state);
    await expectPostgresRefusal(newFile({ ...available, sha256: undefined }), state);
    await expectPostgresRefusal(newFile({ ...available, availableAt: undefined }), state);
    await expect(newFile(available)).resolves.toMatchObject({ file: { state: 'available', sizeBytes: 1024 } });
    await expect(newFile({ state: 'deleted' })).resolves.toBeDefined();

    const size = { code: check, constraint: 'files_size_check' };
    await expect(newFile({ sizeBytes: 25 * MIB })).resolves.toBeDefined();
    await expectPostgresRefusal(newFile({ sizeBytes: 25 * MIB + 1 }), size);
    await expectPostgresRefusal(newFile({ sizeBytes: 0 }), size);
    await expectPostgresRefusal(newFile({ sizeBytes: -5 }), size);
  });

  it('the sha256 is 64-character lowercase hex and the MIME type follows the type/subtype format', async () => {
    await expectPostgresRefusal(newFile({ sha256: 'ZZ'.repeat(32) }), { code: check, constraint: 'files_sha256_check' });
    await expectPostgresRefusal(newFile({ sha256: 'AB'.repeat(32) }), { code: check, constraint: 'files_sha256_check' });
    for (const mimeType of ['pdf', 'Application/PDF', 'application/', '/pdf', 'a b/c']) {
      await expectPostgresRefusal(newFile({ mimeType }), { code: check, constraint: 'files_mime_type_check' });
    }
    for (const mimeType of ['application/pdf', 'image/svg+xml', 'application/vnd.ms-excel']) {
      await expect(newFile({ mimeType })).resolves.toBeDefined();
    }
  });

  it('the file only exists as an item of type file', async () => {
    await expectPostgresRefusal(
      db().insert(files).values({ workspaceId: a.workspaceId, itemId: a.taskId, storageKey: randomUUID(), mimeType: 'text/plain' }),
      { code: PG_ERROR.foreignKeyViolation, constraint: 'files_item_fk' },
    );
  });
});

describe('attachments', () => {
  it('[db:attachment-owner] an owner that is not a task, doc or chat is refused, and so is the same active file twice on the same owner', async () => {
    const author = { workspaceId: a.workspaceId, authorActorId: a.actorId };
    const { item: file } = await insertFileRow(db(), { workspaceId: a.workspaceId, authorActorId: a.actorId });
    const { item: otherFile } = await insertFileRow(db(), { workspaceId: a.workspaceId, authorActorId: a.actorId });
    const chat = await insertItemRow(db(), { workspaceId: a.workspaceId, authorActorId: a.actorId, type: 'chat' });
    const meeting = await insertItemRow(db(), { workspaceId: a.workspaceId, authorActorId: a.actorId, type: 'meeting' });
    const owner = { code: check, constraint: 'attachments_owner_type_check' };

    await expectPostgresRefusal(createAttachment(db(), { ...author, ownerItemId: otherFile.id, ownerItemType: 'file', fileItemId: file.id }), owner);
    await expectPostgresRefusal(createAttachment(db(), { ...author, ownerItemId: meeting.id, ownerItemType: 'meeting', fileItemId: file.id }), owner);
    await expectPostgresRefusal(createAttachment(db(), { ...author, ownerItemId: a.taskId, ownerItemType: 'doc', fileItemId: file.id }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'attachments_owner_fk',
    });

    const onTask = await createAttachment(db(), { ...author, ownerItemId: a.taskId, fileItemId: file.id });
    await createAttachment(db(), { ...author, ownerItemId: a.docId, ownerItemType: 'doc', fileItemId: file.id });
    await createAttachment(db(), { ...author, ownerItemId: chat.id, ownerItemType: 'chat', fileItemId: file.id });

    await expectPostgresRefusal(createAttachment(db(), { ...author, ownerItemId: a.taskId, fileItemId: file.id }), {
      code: unique,
      constraint: 'attachments_owner_file_unique_idx',
    });
    await createAttachment(db(), { ...author, ownerItemId: a.taskId, fileItemId: otherFile.id });
    await testDb.pool.query(`UPDATE attachments SET deleted_at = now() WHERE id = $1`, [onTask.id]);
    await expect(createAttachment(db(), { ...author, ownerItemId: a.taskId, fileItemId: file.id })).resolves.toBeDefined();
  });
});
