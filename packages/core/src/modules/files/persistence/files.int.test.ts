import { ATTACHMENT_MAX_BYTES as CONTRACT_MAX_BYTES, type FileResponse } from '@physalis/contracts';
import { ATTACHMENT_MAX_BYTES as DB_MAX_BYTES, activity, attachments, files, idempotencyKeys, items } from '@physalis/db';
import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import {
  activityOf,
  archiveTask,
  createChatConversation,
  createCoreFixture,
  createTaskViaCore,
  createUserActor,
  deleteTask,
  insertDocRow,
  insertFileRow,
  holdLock,
  insertItemRow,
  openTestDb,
  startTestS3,
  taskState,
  waitFor,
  waitingSessions,
  type CoreFixture,
  type RunningTestS3,
  type TestDb,
} from '@physalis/testing';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { AwsClient } from 'aws4fetch';
import { and, asc, count, eq, sql } from 'drizzle-orm';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure, StorageFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';
import { lockFilesInOrder, markFilesDeletedIfUnlinked } from './file-access.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let s3: RunningTestS3;
let s3Client: AwsClient;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  [testDb, s3] = await Promise.all([openTestDb({ max: 20 }), startTestS3()]);
  s3Client = new AwsClient({ ...s3.app, service: 's3', region: s3.region, retries: 0 });
  core = createCore(testDb.db, {
    storage: { endpoint: s3.endpoint, bucket: s3.bucket, accessKeyId: s3.app.accessKeyId, secretAccessKey: s3.app.secretAccessKey, region: s3.region, retryDelaysMs: [200, 600, 1800] },
  });
  await testDb.pool.query(`
    CREATE TABLE test_failure_target (workspace_id uuid PRIMARY KEY, stage text NOT NULL);
    CREATE FUNCTION test_fail_attachment() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM test_failure_target WHERE workspace_id = NEW.workspace_id AND stage = TG_ARGV[0]) THEN
        RAISE EXCEPTION 'failure provoked after writing the link' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER test_fail_activity BEFORE INSERT ON activity FOR EACH ROW EXECUTE FUNCTION test_fail_attachment('activity');
    CREATE TRIGGER test_fail_idempotency BEFORE UPDATE ON idempotency_keys FOR EACH ROW EXECUTE FUNCTION test_fail_attachment('idempotency');
  `);
}, 360_000);

afterAll(async () => {
  await testDb.dispose();
  await s3.stop();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the attachments');
  exporter.reset();
});

afterEach(async () => {
  await testDb.pool.query('DELETE FROM test_failure_target');
});

const key = () => randomUUID();
const PDF_HEAD = Buffer.from('%PDF-1.7\n');
const pdfBytes = (size: number) => Buffer.concat([PDF_HEAD, randomBytes(size - PDF_HEAD.length)]);
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function streamOf(bytes: Buffer, chunkSize = 64 * 1024): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.subarray(offset, offset + chunkSize));
      offset += chunkSize;
    },
  });
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  for await (const chunk of stream) parts.push(chunk);
  return Buffer.concat(parts);
}

function upload(context: { workspaceId: string; actorId: string }, name: string, bytes: Buffer, contentType: string | null = null): Promise<FileResponse> {
  return core.uploadFile(context, { name, contentType, contentLength: bytes.length, body: streamOf(bytes) });
}

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('should refuse');
}

const validationOf = (path: string, code: string) => ({ kind: 'validation', issues: [{ path: [path], code }] });

async function task(title = 'Task') {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title });
}

async function doc() {
  return (await insertDocRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, spaceId: fx.spaceId })).item;
}

const fileRow = async (fileId: string) => {
  const [row] = await testDb.db.select().from(files).where(eq(files.itemId, fileId));
  return row;
};

const attachmentRows = async (ownerId: string) =>
  testDb.db
    .select()
    .from(attachments)
    .where(and(eq(attachments.workspaceId, fx.workspaceId), eq(attachments.ownerItemId, ownerId)))
    .orderBy(asc(attachments.createdAt), asc(attachments.id));

const attachmentActivities = async (taskId: string) =>
  (await activityOf(testDb.db, fx.workspaceId, taskId)).filter((row) => row.operation.endsWith('_attachment'));

const objectUrl = (storageKey: string) => `${s3.endpoint}/${s3.bucket}/${storageKey}`;
async function objectStatus(storageKey: string, method: 'HEAD' | 'GET' = 'HEAD'): Promise<{ status: number; size: number | null }> {
  const response = await s3Client.fetch(objectUrl(storageKey), { method });
  const body = Buffer.from(await response.arrayBuffer());
  const length = response.headers.get('content-length');
  return { status: response.status, size: method === 'GET' ? body.length : length === null ? null : Number(length) };
}

async function readyFile(name = 'note.pdf', size = 2048) {
  const file = await upload(fx.ctx, name, pdfBytes(size));
  const row = await fileRow(file.id);
  return { file, storageKey: row?.storageKey ?? '' };
}

describe('[core:attachment-lifecycle] upload, attach and detach', () => {
  it('[core:attachment-lifecycle] uploads as a stream: pending while sending, then available with size, sha256, type and FILE-n; only then attaches; detaching deletes the link and the file becomes deleted', async () => {
    const bytes = pdfBytes(300_000);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let step = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        step += 1;
        if (step === 1) controller.enqueue(bytes.subarray(0, 100_000));
        else if (step === 2) {
          await gate;
          controller.enqueue(bytes.subarray(100_000));
        } else controller.close();
      },
    });
    const uploading = core.uploadFile(fx.ctx, { name: '  final report.pdf ', contentType: 'text/plain', contentLength: bytes.length, body });

    await waitFor(async () => (await testDb.db.select().from(files).where(eq(files.workspaceId, fx.workspaceId))).length === 1, { timeoutMs: 20_000, description: 'the pending file to appear' });
    const [pending] = await testDb.db.select().from(files).where(eq(files.workspaceId, fx.workspaceId));
    expect(pending).toMatchObject({ state: 'pending', sizeBytes: null, sha256: null, availableAt: null, mimeType: 'application/pdf' });
    const target = await task();
    const early = await domainErrorOf(core.addAttachment(fx.ctx, target.id, { fileId: pending?.itemId ?? '' }, key()));
    expect(early).toEqual(validationOf('fileId', 'file_not_available'));

    release();
    const file = await uploading;

    expect(file).toMatchObject({ ref: 'FILE-1', name: 'final report.pdf', mimeType: 'application/pdf', sizeBytes: bytes.length, sha256: sha(bytes) });
    const row = await fileRow(file.id);
    expect(row).toMatchObject({ state: 'available', sizeBytes: bytes.length, sha256: sha(bytes), storageKey: `${fx.workspaceId}/${file.id}` });
    expect(row?.availableAt).toBeInstanceOf(Date);
    expect(await objectStatus(`${fx.workspaceId}/${file.id}`)).toEqual({ status: 200, size: bytes.length });
    const [item] = await testDb.db.select({ type: items.type, title: items.title, ref: items.ref }).from(items).where(eq(items.id, file.id));
    expect(item).toEqual({ type: 'file', title: 'final report.pdf', ref: 'FILE-1' });

    const { response: attached, replayed } = await core.addAttachment(fx.ctx, target.id, { fileId: file.id }, key());
    expect(replayed).toBe(false);
    expect(attached).toMatchObject({
      ownerId: target.id,
      file: { id: file.id, ref: 'FILE-1', name: 'final report.pdf', mimeType: 'application/pdf', sizeBytes: bytes.length },
      author: { id: fx.actorId, kind: 'user' },
    });
    expect((await attachmentRows(target.id))[0]).toMatchObject({ id: attached.id, deletedAt: null, ownerItemType: 'task', authorActorId: fx.actorId });

    const removed = await core.removeAttachment(fx.ctx, target.id, attached.id, key());
    expect(removed.response).toEqual({ id: attached.id });
    expect((await attachmentRows(target.id))[0]?.deletedAt).toBeInstanceOf(Date);
    expect((await fileRow(file.id))?.state).toBe('deleted');
  }, 60_000);

  it('[core:attachment-lifecycle] the contract limit is the same as the database one, and the FILE-n ref advances with each file', async () => {
    expect(CONTRACT_MAX_BYTES).toBe(DB_MAX_BYTES);
    const first = await upload(fx.ctx, 'a.txt', Buffer.from('one'), 'text/plain');
    const second = await upload(fx.ctx, 'b.txt', Buffer.from('two'), 'text/plain');
    expect([first.ref, second.ref]).toEqual(['FILE-1', 'FILE-2']);
    expect([first.mimeType, second.mimeType]).toEqual(['text/plain', 'text/plain']);
  });

  it('[core:attachment-lifecycle] a body the client already sent empty or without Content-Length is validation, and above 25 MiB is too_large, all without creating anything', async () => {
    const empty = await domainErrorOf(core.uploadFile(fx.ctx, { name: 'empty', contentType: null, contentLength: 0, body: streamOf(Buffer.alloc(0)) }));
    expect(empty).toEqual({ kind: 'validation', issues: [{ path: ['body'], code: 'empty' }] });
    const noLength = await domainErrorOf(core.uploadFile(fx.ctx, { name: 'without', contentType: null, contentLength: null, body: streamOf(Buffer.from('x')) }));
    expect(noLength).toEqual({ kind: 'validation', issues: [{ path: ['header', 'content-length'], code: 'required' }] });
    const badName = await domainErrorOf(upload(fx.ctx, '  ', Buffer.from('x')));
    expect(badName).toMatchObject({ kind: 'validation', issues: [{ path: ['name'] }] });
    const tooLarge = await rejectionOf(core.uploadFile(fx.ctx, { name: 'large', contentType: null, contentLength: CONTRACT_MAX_BYTES + 1, body: streamOf(Buffer.from('x')) }));
    expect(tooLarge).toBeInstanceOf(StorageFailure);
    expect(tooLarge).toMatchObject({ kind: 'too_large' });
    expect(await testDb.db.select().from(files).where(eq(files.workspaceId, fx.workspaceId))).toHaveLength(0);
  });
});

describe('[core:attachment-attach-only-ready] only attaches a ready file and allows sharing across owners', () => {
  it('[core:attachment-attach-only-ready] pending, deleted, duplicate on same owner and from another workspace do not attach; sharing onto a second owner succeeds', async () => {
    const target = await task();
    const other = await task('Another task');
    const pending = await insertFileRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId });
    const deleted = await insertFileRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, state: 'deleted' });
    const { file: ready } = await readyFile();
    await core.addAttachment(fx.ctx, other.id, { fileId: ready.id }, key());
    const foreign = await createCoreFixture(testDb.db, 'Another workspace of the attachments');
    const foreignFile = await insertFileRow(testDb.db, { workspaceId: foreign.workspaceId, authorActorId: foreign.actorId });

    expect(await domainErrorOf(core.addAttachment(fx.ctx, target.id, { fileId: pending.item.id }, key()))).toEqual(validationOf('fileId', 'file_not_available'));
    expect(await domainErrorOf(core.addAttachment(fx.ctx, target.id, { fileId: deleted.item.id }, key()))).toEqual(validationOf('fileId', 'file_not_available'));
    expect(await domainErrorOf(core.addAttachment(fx.ctx, other.id, { fileId: ready.id }, key()))).toEqual(validationOf('fileId', 'file_already_attached'));
    expect(await domainErrorOf(core.addAttachment(fx.ctx, target.id, { fileId: foreignFile.item.id }, key()))).toEqual({ kind: 'not_found', resource: 'file' });
    expect(await domainErrorOf(core.addAttachment(fx.ctx, target.id, { fileId: randomUUID() }, key()))).toEqual({ kind: 'not_found', resource: 'file' });
    expect(await attachmentRows(target.id)).toHaveLength(0);

    const shared = (await core.addAttachment(fx.ctx, target.id, { fileId: ready.id }, key())).response;
    expect(shared.file.id).toBe(ready.id);
    expect(await attachmentRows(target.id)).toHaveLength(1);
    expect(await attachmentRows(other.id)).toHaveLength(1);
  });

  it('[core:attachment-multi-owner] detaching one of two owners keeps the file available; sharing a chat file to a task makes it downloadable by another member', async () => {
    const { actor: teammate } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Coworker' });
    const teammateCtx = { workspaceId: fx.workspaceId, actorId: teammate.id };
    const { item: chat } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, title: 'Chat' });
    const target = await task('Shared');
    const bytes = pdfBytes(512);
    const shared = await upload(fx.ctx, 'shared.pdf', bytes);
    const chatOnly = await upload(fx.ctx, 'so-chat.pdf', pdfBytes(256));

    await core.addAttachment(fx.ctx, chat.id, { fileId: shared.id }, key());
    await core.addAttachment(fx.ctx, chat.id, { fileId: chatOnly.id }, key());
    expect(await domainErrorOf(core.openFile(teammateCtx, shared.id))).toEqual({ kind: 'not_found', resource: 'file' });

    const onTask = (await core.addAttachment(fx.ctx, target.id, { fileId: shared.id }, key())).response;
    const opened = await core.openFile(teammateCtx, shared.id);
    expect(await readAll(opened.body)).toEqual(bytes);

    await core.deleteConversation(fx.ctx, chat.id, key());
    expect((await fileRow(chatOnly.id))?.state).toBe('deleted');
    expect((await fileRow(shared.id))?.state).toBe('available');
    await (await core.openFile(teammateCtx, shared.id)).body.cancel();

    await core.removeAttachment(fx.ctx, target.id, onTask.id, key());
    expect((await fileRow(shared.id))?.state).toBe('deleted');

    await testDb.db.transaction(async (tx) => {
      await lockFilesInOrder(tx, fx.workspaceId, []);
      await markFilesDeletedIfUnlinked(tx, fx.workspaceId, []);
    });
  });
});

describe('[core:attachment-valid-owner] the owner of the attachment', () => {
  it('[core:attachment-valid-owner] attaches to the task and the doc, and refuses an owner that is deleted, of another type, of another workspace or archived, with the error and the decision path', async () => {
    const target = await task();
    const document = await doc();
    const { file: forTask } = await readyFile('task.pdf');
    const { file: forDoc } = await readyFile('doc.pdf');
    expect((await core.addAttachment(fx.ctx, target.id, { fileId: forTask.id }, key())).response.ownerId).toBe(target.id);
    const onDoc = (await core.addAttachment(fx.ctx, document.id, { fileId: forDoc.id }, key())).response;
    expect(onDoc.ownerId).toBe(document.id);
    expect((await attachmentRows(document.id))[0]?.ownerItemType).toBe('doc');

    const { file } = await readyFile('free.pdf');
    const attempt = (ownerId: string) => domainErrorOf(core.addAttachment(fx.ctx, ownerId, { fileId: file.id }, key()));
    const removedTask = await task('Deleted one');
    await deleteTask(testDb.db, removedTask.id);
    expect(await attempt(removedTask.id)).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await attempt(randomUUID())).toEqual({ kind: 'not_found', resource: 'task' });
    const meeting = await insertItemRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, type: 'meeting' });
    expect(await attempt(meeting.id)).toEqual(validationOf('ownerId', 'owner_not_supported'));
    const anotherFile = await insertFileRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId });
    expect(await attempt(anotherFile.item.id)).toEqual(validationOf('ownerId', 'owner_not_supported'));
    const foreign = await createCoreFixture(testDb.db, 'Another workspace of the owner');
    const foreignTask = await createTaskViaCore(testDb.db, { workspaceId: foreign.workspaceId, actorId: foreign.actorId, listId: foreign.listId });
    expect(await attempt(foreignTask.id)).toEqual({ kind: 'not_found', resource: 'task' });
    const archivedTask = await task('Archived one');
    await archiveTask(testDb.db, archivedTask.id);
    expect(await attempt(archivedTask.id)).toEqual(validationOf('ownerId', 'owner_archived'));
    const archivedDoc = await doc();
    await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, archivedDoc.id));
    expect(await attempt(archivedDoc.id)).toEqual(validationOf('ownerId', 'owner_archived'));
    expect(await testDb.db.select().from(attachments).where(eq(attachments.fileItemId, file.id))).toHaveLength(0);
  });
});

describe('[core:attachment-activity] the attachments activity', () => {
  it('[core:attachment-activity] one activity per attach and per detach on the task, with null revision and the name; none for doc nor for discard; the task revision does not change', async () => {
    const target = await task();
    const before = await taskState(testDb.db, fx.workspaceId, target.id);
    const { file } = await readyFile('contract.pdf');

    const attached = (await core.addAttachment(fx.ctx, target.id, { fileId: file.id }, key())).response;
    await core.removeAttachment(fx.ctx, target.id, attached.id, key());

    const entries = await attachmentActivities(target.id);
    expect(entries.map((entry) => entry.operation)).toEqual(['add_attachment', 'remove_attachment']);
    expect(entries[0]).toMatchObject({ revision: null, before: null, after: { attachmentId: attached.id, fileId: file.id, name: 'contract.pdf' } });
    expect(entries[1]).toMatchObject({ revision: null, before: { attachmentId: attached.id, fileId: file.id, name: 'contract.pdf' }, after: null });
    const rows = await testDb.db.select({ sessionId: activity.sessionId, actorId: activity.actorId }).from(activity).where(and(eq(activity.itemId, target.id), eq(activity.operation, 'add_attachment')));
    expect(rows).toEqual([{ sessionId: null, actorId: fx.actorId }]);
    expect(await taskState(testDb.db, fx.workspaceId, target.id)).toEqual(before);

    const document = await doc();
    const { file: docFile } = await readyFile('doc.pdf');
    const onDoc = (await core.addAttachment(fx.ctx, document.id, { fileId: docFile.id }, key())).response;
    await core.removeAttachment(fx.ctx, document.id, onDoc.id, key());
    const { file: loose } = await readyFile('loose.pdf');
    await core.discardFile(fx.ctx, loose.id, key());
    const all = await testDb.db.select({ operation: activity.operation }).from(activity).where(eq(activity.workspaceId, fx.workspaceId));
    expect(all.filter((row) => row.operation.endsWith('_attachment'))).toHaveLength(2);
    expect(await activityOf(testDb.db, fx.workspaceId, document.id)).toEqual([]);
  });
});

describe('[core:attachment-idempotent] the idempotency key', () => {
  it('[core:attachment-idempotent] the same key does not duplicate, another request with it is a conflict, and the same key at the same time attaches only once', async () => {
    const target = await task();
    const { file } = await readyFile();
    const same = key();
    const first = await core.addAttachment(fx.ctx, target.id, { fileId: file.id }, same);
    const again = await core.addAttachment(fx.ctx, target.id, { fileId: file.id }, same);
    expect(first.replayed).toBe(false);
    expect(again).toEqual({ response: first.response, replayed: true });
    expect(await attachmentRows(target.id)).toHaveLength(1);
    expect(await attachmentActivities(target.id)).toHaveLength(1);

    const { file: other } = await readyFile('other.pdf');
    expect(await domainErrorOf(core.addAttachment(fx.ctx, target.id, { fileId: other.id }, same))).toEqual({ kind: 'conflict', reason: 'idempotency' });

    const removal = key();
    const removed = await core.removeAttachment(fx.ctx, target.id, first.response.id, removal);
    expect(await core.removeAttachment(fx.ctx, target.id, first.response.id, removal)).toEqual({ response: removed.response, replayed: true });
    expect(await domainErrorOf(core.removeAttachment(fx.ctx, target.id, first.response.id, key()))).toEqual({ kind: 'not_found', resource: 'attachment' });

    const discard = key();
    const discarded = await core.discardFile(fx.ctx, other.id, discard);
    expect(await core.discardFile(fx.ctx, other.id, discard)).toEqual({ response: discarded.response, replayed: true });

    const racing = await task('Race');
    const { file: racingFile } = await readyFile('race.pdf');
    const racingKey = key();
    const results = await Promise.all(Array.from({ length: 5 }, () => core.addAttachment(fx.ctx, racing.id, { fileId: racingFile.id }, racingKey)));
    expect(results.filter((result) => !result.replayed)).toHaveLength(1);
    expect(new Set(results.map((result) => result.response.id)).size).toBe(1);
    expect(await attachmentRows(racing.id)).toHaveLength(1);
    expect(await attachmentActivities(racing.id)).toHaveLength(1);
  });
});

describe('[core:attachment-person-only] the agent does not touch files', () => {
  it('[core:attachment-person-only] the agent does not upload, attach, list, detach, discard nor download, and nothing is written', async () => {
    const target = await task();
    const { file } = await readyFile();
    const attached = (await core.addAttachment(fx.ctx, target.id, { fileId: file.id }, key())).response;
    const { file: loose } = await readyFile('loose.pdf');
    const agent = { workspaceId: fx.workspaceId, actorId: fx.agentActorId };
    const filesBefore = await testDb.db.select().from(files).where(eq(files.workspaceId, fx.workspaceId));
    const keysBefore = await testDb.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.workspaceId, fx.workspaceId));

    const forbidden = { kind: 'forbidden' };
    expect(await domainErrorOf(upload(agent, 'agent.pdf', pdfBytes(100)))).toEqual(forbidden);
    expect(await domainErrorOf(core.addAttachment(agent, target.id, { fileId: loose.id }, key()))).toEqual(forbidden);
    expect(await domainErrorOf(core.listAttachments(agent, target.id))).toEqual(forbidden);
    expect(await domainErrorOf(core.removeAttachment(agent, target.id, attached.id, key()))).toEqual(forbidden);
    expect(await domainErrorOf(core.discardFile(agent, loose.id, key()))).toEqual(forbidden);
    expect(await domainErrorOf(core.openFile(agent, file.id))).toEqual(forbidden);

    expect(await testDb.db.select().from(files).where(eq(files.workspaceId, fx.workspaceId))).toEqual(filesBefore);
    expect(await testDb.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.workspaceId, fx.workspaceId))).toEqual(keysBefore);
    expect((await attachmentRows(target.id)).filter((row) => row.deletedAt === null)).toHaveLength(1);
  });
});

describe('[core:attachment-other-workspace] isolation between workspaces', () => {
  it('[core:attachment-other-workspace] listing, attaching, downloading, detaching and discarding with an id from another workspace gives not_found, leaking nothing; what is uploaded stays in the workspace of who uploaded it', async () => {
    const target = await task();
    const { file, storageKey } = await readyFile();
    const attached = (await core.addAttachment(fx.ctx, target.id, { fileId: file.id }, key())).response;
    const { file: loose } = await readyFile('loose.pdf');
    const foreign = await createCoreFixture(testDb.db, 'Another workspace');
    const foreignTask = await createTaskViaCore(testDb.db, { workspaceId: foreign.workspaceId, actorId: foreign.actorId, listId: foreign.listId });
    const notFound = (resource: string) => ({ kind: 'not_found', resource });

    expect(await domainErrorOf(core.listAttachments(foreign.ctx, target.id))).toEqual(notFound('task'));
    expect(await domainErrorOf(core.addAttachment(foreign.ctx, foreignTask.id, { fileId: loose.id }, key()))).toEqual(notFound('file'));
    expect(await domainErrorOf(core.addAttachment(foreign.ctx, target.id, { fileId: loose.id }, key()))).toEqual(notFound('file'));
    expect(await domainErrorOf(core.openFile(foreign.ctx, file.id))).toEqual(notFound('file'));
    expect(await domainErrorOf(core.removeAttachment(foreign.ctx, target.id, attached.id, key()))).toEqual(notFound('attachment'));
    expect(await domainErrorOf(core.discardFile(foreign.ctx, loose.id, key()))).toEqual(notFound('file'));
    expect((await fileRow(loose.id))?.state).toBe('available');
    expect((await attachmentRows(target.id))[0]?.deletedAt).toBeNull();

    const foreignFile = await upload(foreign.ctx, 'theirs.pdf', pdfBytes(500));
    expect((await fileRow(foreignFile.id))?.storageKey).toBe(`${foreign.workspaceId}/${foreignFile.id}`);
    expect(await objectStatus(storageKey)).toMatchObject({ status: 200 });
    expect(await core.listAttachments(foreign.ctx, foreignTask.id)).toEqual({ items: [] });
  });
});

describe('[core:attachment-list] the owner listing', () => {
  it('[core:attachment-list] comes in creation order, without the detached ones, and an archived, deleted or attachment-less owner behaves', async () => {
    const target = await task();
    expect(await core.listAttachments(fx.ctx, target.id)).toEqual({ items: [] });
    const names = ['first.pdf', 'second.pdf', 'third.pdf'];
    const ids: string[] = [];
    for (const name of names) {
      const { file } = await readyFile(name);
      ids.push((await core.addAttachment(fx.ctx, target.id, { fileId: file.id }, key())).response.id);
    }
    expect((await core.listAttachments(fx.ctx, target.id)).items.map((item) => item.file.name)).toEqual(names);

    await core.removeAttachment(fx.ctx, target.id, ids[1] ?? '', key());
    const listed = await core.listAttachments(fx.ctx, target.id);
    expect(listed.items.map((item) => item.id)).toEqual([ids[0], ids[2]]);
    expect(listed.items[0]).toMatchObject({ ownerId: target.id, author: { id: fx.actorId, kind: 'user' }, file: { ref: 'FILE-1', mimeType: 'application/pdf', sizeBytes: 2048 } });

    const document = await doc();
    const { file } = await readyFile('doc.pdf');
    await core.addAttachment(fx.ctx, document.id, { fileId: file.id }, key());
    expect((await core.listAttachments(fx.ctx, document.id)).items).toHaveLength(1);

    const archived = await task('Archived one');
    await archiveTask(testDb.db, archived.id);
    expect(await domainErrorOf(core.listAttachments(fx.ctx, archived.id))).toEqual({ kind: 'not_found', resource: 'task' });
    await deleteTask(testDb.db, target.id);
    expect(await domainErrorOf(core.listAttachments(fx.ctx, target.id))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(core.listAttachments(fx.ctx, 'TASK-1'))).toEqual(validationOf('ownerId', 'invalid_format'));
    const meeting = await insertItemRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, type: 'meeting' });
    expect(await domainErrorOf(core.listAttachments(fx.ctx, meeting.id))).toEqual(validationOf('ownerId', 'owner_not_supported'));
  });
});

describe('[core:attachment-download] downloading the file', () => {
  it('[core:attachment-download] downloads the same bytes (equal sha256) of a 5 MB file, with the metadata', async () => {
    const bytes = pdfBytes(5 * 1024 * 1024);
    const file = await upload(fx.ctx, 'large.pdf', bytes);

    const opened = await core.openFile(fx.ctx, file.id);

    expect(opened.file).toEqual(file);
    const downloaded = await readAll(opened.body);
    expect(downloaded).toHaveLength(bytes.length);
    expect(sha(downloaded)).toBe(sha(bytes));
    expect(sha(downloaded)).toBe(file.sha256);
  }, 60_000);

  it('[core:attachment-download] pending, deleted and nonexistent give not_found; an object with another size is unavailable and cancels the read', async () => {
    const pending = await insertFileRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId });
    const deleted = await insertFileRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, state: 'deleted' });
    expect(await domainErrorOf(core.openFile(fx.ctx, pending.item.id))).toEqual({ kind: 'not_found', resource: 'file' });
    expect(await domainErrorOf(core.openFile(fx.ctx, deleted.item.id))).toEqual({ kind: 'not_found', resource: 'file' });
    expect(await domainErrorOf(core.openFile(fx.ctx, randomUUID()))).toEqual({ kind: 'not_found', resource: 'file' });
    expect(await domainErrorOf(core.openFile(fx.ctx, 'not-a-uuid'))).toEqual(validationOf('fileId', 'invalid_format'));

    const { file, storageKey } = await readyFile();
    await s3Client.fetch(objectUrl(storageKey), { method: 'PUT', body: Buffer.from('other size') });
    expect(await rejectionOf(core.openFile(fx.ctx, file.id))).toMatchObject({ name: 'StorageFailure', kind: 'unavailable' });
  });
});

describe('[core:attachment-discard] discarding the file', () => {
  it('[core:attachment-discard] discards pending and ready without link; with a link it is file_in_use; discarded again is not_found', async () => {
    const pending = await insertFileRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId });
    const { file: ready } = await readyFile();
    const { file: linked } = await readyFile('linked.pdf');
    const target = await task();
    await core.addAttachment(fx.ctx, target.id, { fileId: linked.id }, key());

    expect((await core.discardFile(fx.ctx, pending.item.id, key())).response).toEqual({ id: pending.item.id });
    expect((await core.discardFile(fx.ctx, ready.id, key())).response).toEqual({ id: ready.id });
    expect((await fileRow(pending.item.id))?.state).toBe('deleted');
    expect((await fileRow(ready.id))?.state).toBe('deleted');
    expect(await domainErrorOf(core.discardFile(fx.ctx, linked.id, key()))).toEqual(validationOf('fileId', 'file_in_use'));
    expect((await fileRow(linked.id))?.state).toBe('available');
    expect(await domainErrorOf(core.discardFile(fx.ctx, ready.id, key()))).toEqual({ kind: 'not_found', resource: 'file' });
    expect(await domainErrorOf(core.discardFile(fx.ctx, 'x', key()))).toEqual(validationOf('fileId', 'invalid_format'));
  });

  it('[core:attachment-discard] discarding the file that is still uploading makes the upload end in not_found file, without leaving the object', async () => {
    const bytes = pdfBytes(200_000);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let step = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        step += 1;
        if (step === 1) controller.enqueue(bytes.subarray(0, 100_000));
        else if (step === 2) {
          await gate;
          controller.enqueue(bytes.subarray(100_000));
        } else controller.close();
      },
    });
    const uploading = core.uploadFile(fx.ctx, { name: 'canceled.pdf', contentType: null, contentLength: bytes.length, body });
    const settled = rejectionOf(uploading);
    await waitFor(async () => (await testDb.db.select().from(files).where(eq(files.workspaceId, fx.workspaceId))).length === 1, { timeoutMs: 20_000, description: 'the pending file to appear' });
    const [pending] = await testDb.db.select().from(files).where(eq(files.workspaceId, fx.workspaceId));

    await core.discardFile(fx.ctx, pending?.itemId ?? '', key());
    release();

    expect(await settled).toMatchObject({ error: { kind: 'not_found', resource: 'file' } });
    expect((await fileRow(pending?.itemId ?? ''))?.state).toBe('deleted');
    expect((await objectStatus(pending?.storageKey ?? '')).status).toBe(404);
  }, 60_000);
});

describe('[core:attachment-detach-race] two detachments at the same time', () => {
  it('[core:attachment-detach-race] whoever waits for the file lock rereads the already detached link and gets not_found attachment', async () => {
    const target = await task();
    const { file } = await readyFile();
    const attached = (await core.addAttachment(fx.ctx, target.id, { fileId: file.id }, key())).response;
    const held = await holdLock(testDb.db, (tx) => tx.select({ id: files.itemId }).from(files).where(eq(files.itemId, file.id)).for('update'));

    const waiting = domainErrorOf(core.removeAttachment(fx.ctx, target.id, attached.id, key()));
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) >= 1, { timeoutMs: 20_000, description: 'the unlinking to wait for the file lock' });
    await testDb.db.update(attachments).set({ deletedAt: sql`now()` }).where(eq(attachments.id, attached.id));
    await held.release();

    expect(await waiting).toEqual({ kind: 'not_found', resource: 'attachment' });
  });
});

describe('[core:attachment-rollback] failure after the link is written', () => {
  for (const stage of ['activity', 'idempotency'] as const) {
    it(`[core:attachment-rollback] failing to write ${stage} undoes the link, the activity and the key, and the same key works afterwards`, async () => {
      const target = await task();
      const { file } = await readyFile();
      const attempt = key();
      await testDb.pool.query('INSERT INTO test_failure_target (workspace_id, stage) VALUES ($1, $2)', [fx.workspaceId, stage]);

      const error = await rejectionOf(core.addAttachment(fx.ctx, target.id, { fileId: file.id }, attempt));

      expect(error).toBeInstanceOf(PersistenceError);
      expect(error).toMatchObject({ code: 'P0001', message: 'database failure (SQLSTATE P0001)' });
      expect(await attachmentRows(target.id)).toHaveLength(0);
      expect(await attachmentActivities(target.id)).toHaveLength(0);
      const [stored] = await testDb.db.select({ total: count() }).from(idempotencyKeys).where(and(eq(idempotencyKeys.workspaceId, fx.workspaceId), eq(idempotencyKeys.key, attempt)));
      expect(stored?.total).toBe(0);
      expect((await fileRow(file.id))?.state).toBe('available');

      await testDb.pool.query('DELETE FROM test_failure_target');
      expect((await core.addAttachment(fx.ctx, target.id, { fileId: file.id }, attempt)).replayed).toBe(false);
      expect(await attachmentRows(target.id)).toHaveLength(1);
    });
  }

  it('[core:attachment-rollback] a failure writing the detach activity keeps the link and the file as they were', async () => {
    const target = await task();
    const { file } = await readyFile();
    const attached = (await core.addAttachment(fx.ctx, target.id, { fileId: file.id }, key())).response;
    await testDb.pool.query('INSERT INTO test_failure_target (workspace_id, stage) VALUES ($1, $2)', [fx.workspaceId, 'activity']);

    expect(await rejectionOf(core.removeAttachment(fx.ctx, target.id, attached.id, key()))).toBeInstanceOf(PersistenceError);

    expect((await attachmentRows(target.id))[0]?.deletedAt).toBeNull();
    expect((await fileRow(file.id))?.state).toBe('available');
  });
});

describe('[core:attachment-spans] the spans of the files', () => {
  const FILE_SPANS = ['file.upload', 'file.open', 'file.discard', 'attachment.list', 'attachment.add', 'attachment.remove'];
  const spansNow = (): ReadableSpan[] => exporter.getFinishedSpans().filter((span) => FILE_SPANS.includes(span.name));
  const exported = (span: ReadableSpan) => JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });

  it('[core:attachment-spans] each operation emits the convention span with only allowed attributes, without file name nor S3 key', async () => {
    const SECRET_NAME = 'sensitive-payroll.pdf';
    const target = await task();
    exporter.reset();

    const file = await upload(fx.ctx, SECRET_NAME, pdfBytes(4096));
    const attached = (await core.addAttachment(fx.ctx, target.id, { fileId: file.id }, key())).response;
    await core.listAttachments(fx.ctx, target.id);
    await (await core.openFile(fx.ctx, file.id)).body.cancel();
    await core.removeAttachment(fx.ctx, target.id, attached.id, key());
    const loose = await upload(fx.ctx, 'loose.pdf', pdfBytes(100));
    await core.discardFile(fx.ctx, loose.id, key());

    const spans = spansNow();
    expect(spans.map((span) => span.name)).toEqual(['file.upload', 'attachment.add', 'attachment.list', 'file.open', 'attachment.remove', 'file.upload', 'file.discard']);
    for (const span of spans) {
      expect(span.attributes).toMatchObject({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'attachments' });
      for (const name of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(name), name).toBe(true);
      const text = exported(span);
      expect(text).not.toContain(SECRET_NAME);
      expect(text).not.toContain('payroll');
      expect(text).not.toContain(`${fx.workspaceId}/${file.id}`);
      expect(span.status.code).not.toBe(SpanStatusCode.ERROR);
    }
    expect(spans[0]?.attributes).toMatchObject({ 'file.id': file.id, 'file.size_bytes': 4096, 'file.mime_type': 'application/pdf', 'file.upload_outcome': 'completed' });
    expect(spans[3]?.attributes).toMatchObject({ 'file.id': file.id, 'file.size_bytes': 4096, 'file.mime_type': 'application/pdf' });
  });

  it('[core:attachment-spans] the upload that fails marks the result and the error on the span, without the name nor the S3 message', async () => {
    exporter.reset();
    const tooLong = await rejectionOf(core.uploadFile(fx.ctx, { name: 'confidential.bin', contentType: null, contentLength: 10, body: streamOf(Buffer.alloc(50)) }));
    expect(tooLong).toMatchObject({ kind: 'too_large' });
    const [span] = spansNow();
    if (span === undefined) throw new Error('the upload span was not emitted');
    expect(span.attributes).toMatchObject({ 'file.upload_outcome': 'too_large' });
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    expect(exported(span)).not.toContain('confidential');
  });
});

describe('the file name', () => {
  it('a name that looks like a path becomes only a title: the object key never uses it', async () => {
    const file = await upload(fx.ctx, '../../etc/passwd', pdfBytes(64));

    expect((await fileRow(file.id))?.storageKey).toBe(`${fx.workspaceId}/${file.id}`);
    expect(file.name).toBe('../../etc/passwd');
  });
});
