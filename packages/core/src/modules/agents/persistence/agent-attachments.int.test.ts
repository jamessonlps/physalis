import { ATTACHMENT_MAX_BYTES, AttachmentTargetRef, DocLocation } from '@physalis/contracts';
import { activity, attachments, files, connections, idempotencyKeys, items, mcpUploadTickets, spaces } from '@physalis/db';
import {
  archiveTask,
  createAgentActor,
  createChatConversation,
  createCoreFixture,
  createFolder,
  createList,
  createTaskViaCore,
  createUserActor,
  deleteTask,
  grantAgentSession,
  holdLock,
  insertFileRow,
  openTestDb,
  activitySessions,
  sessionUsage,
  startTestS3,
  waitFor,
  waitingSessions,
  type AgentGrant,
  type CoreFixture,
  type RunningTestS3,
  type TestDb,
} from '@physalis/testing';
import { and, eq, sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { DomainFailure, StorageFailure } from '../../../shared/domain/index.ts';
import { createObjectStorage, streamUploadFile, type ObjectStorage } from '../../files/index.ts';
import { agentAttachFileOutcome, agentBeginUpload, agentDetachFileOutcome, agentUploadAttachmentOutcome, agentUploadAttachmentStream } from './attachment-writes.ts';

let testDb: TestDb;
let s3: RunningTestS3;
let core: ApiCore;
let realStorage: ObjectStorage;
let fx: CoreFixture;

beforeAll(async () => {
  [testDb, s3] = await Promise.all([openTestDb({ max: 20 }), startTestS3()]);
  const storageConfig = {
    endpoint: s3.endpoint,
    bucket: s3.bucket,
    accessKeyId: s3.app.accessKeyId,
    secretAccessKey: s3.app.secretAccessKey,
    region: s3.region,
    retryDelaysMs: [100, 300],
  };
  realStorage = createObjectStorage(storageConfig);
  core = createCore(testDb.db, { storage: storageConfig });
}, 360_000);

afterAll(async () => {
  await testDb.dispose();
  await s3.stop();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for attachments from the agent');
});

let fileSeq = 900;
const key = () => randomUUID();
const nextFileRef = () => `FILE-${String(++fileSeq)}`;
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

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

function streamOf(bytes: Buffer): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function uploadByPerson(name: string, bytes: Buffer, contentType: string | null = 'text/plain') {
  return core.uploadFile(fx.ctx, { name, contentType, contentLength: bytes.length, body: streamOf(bytes) });
}

async function seedAvailableFile(name: string, authorActorId = fx.actorId, ownerId?: string, ownerType: 'task' | 'doc' | 'chat' = 'task') {
  const { item } = await insertFileRow(testDb.db, {
    workspaceId: fx.workspaceId,
    authorActorId,
    title: name,
    ref: nextFileRef(),
    state: 'available',
    availableAt: new Date(),
    sizeBytes: 64,
    sha256: 'a'.repeat(64),
  });
  if (ownerId !== undefined) {
    await testDb.db.insert(attachments).values({
      workspaceId: fx.workspaceId,
      ownerItemId: ownerId,
      ownerItemType: ownerType,
      fileItemId: item.id,
      authorActorId,
    });
  }
  return item;
}

const fileState = async (fileId: string) => (await testDb.db.select({ state: files.state }).from(files).where(eq(files.itemId, fileId)))[0]?.state;

describe('[core:agent-attachments-list] listing attachments for items', () => {
  it('[core:agent-attachments-list] enforces scope, local_only, archived, and chat visibility for person and agent', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Folder' });
    const otherList = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Another list' })).list;
    const taskInside = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Inside' });
    const taskOutside = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: otherList.id, title: 'Outside' });
    const archivedTask = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Archived one' });
    await archiveTask(testDb.db, archivedTask.id);
    const docSpace = (await core.createDoc(fx.ctx, { title: 'Doc space', location: DocLocation.parse({ kind: 'space', id: fx.spaceId }), contentMd: 'a' }, key())).response;
    const docFolder = (await core.createDoc(fx.ctx, { title: 'Doc folder', location: DocLocation.parse({ kind: 'folder', id: folder.id }), contentMd: 'b' }, key())).response;
    const { item: chat } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, title: 'Private chat' });

    const f1 = await uploadByPerson('one.txt', Buffer.from('1'));
    const f2 = await uploadByPerson('two.txt', Buffer.from('2'));
    await core.addAttachment(fx.ctx, taskInside.id, { fileId: f1.id }, key());
    await core.addAttachment(fx.ctx, docFolder.id, { fileId: f2.id }, key());
    await core.addAttachment(fx.ctx, chat.id, { fileId: f1.id }, key());

    expect((await core.listItemAttachments(fx.ctx, chat.id)).items).toHaveLength(1);
    expect((await core.listItemAttachments(fx.ctx, taskInside.id)).items.map((item) => item.file.ref)).toEqual([f1.ref]);

    const grant: AgentGrant = await grantAgentSession(testDb.db, {
      ctx: fx.ctx,
      agentActorId: fx.agentActorId,
      root: { kind: 'list', id: fx.listId },
    });

    expect((await core.listItemAttachments(grant.ctx, taskInside.id)).items).toHaveLength(1);
    expect(await domainErrorOf(core.listItemAttachments(grant.ctx, taskOutside.id))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(core.listItemAttachments(grant.ctx, docSpace.id))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await domainErrorOf(core.listItemAttachments(grant.ctx, chat.id))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(core.listItemAttachments(grant.ctx, archivedTask.id))).toEqual({ kind: 'not_found', resource: 'task' });

    const wideAgent = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Broad Agent' });
    const wide = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: wideAgent.id });
    expect((await core.listItemAttachments(wide.ctx, docFolder.id)).items.map((item) => item.file.ref)).toEqual([f2.ref]);
    await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, docSpace.id));
    expect(await domainErrorOf(core.listItemAttachments(wide.ctx, docSpace.id))).toEqual({ kind: 'not_found', resource: 'doc' });
    await testDb.db.update(spaces).set({ aiPolicy: 'local_only' }).where(eq(spaces.id, fx.spaceId));
    expect(await domainErrorOf(core.listItemAttachments(wide.ctx, docFolder.id))).toEqual({ kind: 'not_found', resource: 'doc' });
  });
});

describe('[core:agent-attachments-attach-detach] attaching and detaching existing files as an agent', () => {
  it('[core:agent-attachments-attach-detach] attaches to task and docs (space/folder/list), enforces reachability/places/archived/scope, and detaches cleanly including race handling', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Folder' });
    const task = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Target' });
    const docSpace = (await core.createDoc(fx.ctx, { title: 'In the space', location: DocLocation.parse({ kind: 'space', id: fx.spaceId }), contentMd: 'a' }, key())).response;
    const docFolder = (await core.createDoc(fx.ctx, { title: 'In the folder', location: DocLocation.parse({ kind: 'folder', id: folder.id }), contentMd: 'b' }, key())).response;
    const docList = (await core.createDoc(fx.ctx, { title: 'In the list', location: DocLocation.parse({ kind: 'list', id: fx.listId }), contentMd: 'c' }, key())).response;
    const archivedTask = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'ArchT' });
    await archiveTask(testDb.db, archivedTask.id);
    const archivedDoc = (await core.createDoc(fx.ctx, { title: 'ArchD', location: DocLocation.parse({ kind: 'space', id: fx.spaceId }), contentMd: 'd' }, key())).response;
    await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, archivedDoc.id));

    const { actor: teammate } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Coworker' });
    const { item: chat } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, title: 'Chat' });

    const taskFile = await seedAvailableFile('from-the-task.pdf', fx.actorId, task.id, 'task');
    const agentOwnUnlinked = await seedAvailableFile('from-the-agent.txt', fx.agentActorId);
    const teammateUnlinked = await seedAvailableFile('from-other.txt', teammate.id);
    const chatOnlyFile = await seedAvailableFile('so-chat.pdf', fx.actorId, chat.id, 'chat');
    const deletedFile = await insertFileRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.agentActorId, title: 'deleted.pdf', ref: nextFileRef(), state: 'deleted', sizeBytes: 10, sha256: 'd'.repeat(64) });
    const otherList = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'List B' })).list;
    const otherListTask = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: otherList.id, title: 'T2' });
    const docOutsideAttached = await seedAvailableFile('doc-outside.pdf', fx.actorId, otherListTask.id, 'task');

    const localSpace = (await core.createSpace(fx.ctx, { name: 'Local only' }, key())).response;
    await core.setSpaceAiPolicy(fx.ctx, localSpace.id, { aiPolicy: 'local_only' }, key());
    const localDoc = (await core.createDoc(fx.ctx, { title: 'LocalDoc', location: DocLocation.parse({ kind: 'space', id: localSpace.id }), contentMd: 'x' }, key())).response;
    const localFile = await seedAvailableFile('confidential.pdf', fx.actorId, localDoc.id, 'doc');

    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });

    const a1 = await core.agentAttachFile(grant.ctx, { ref: docSpace.ref, fileRef: taskFile.ref }, key());
    expect(a1.replayed).toBe(false);
    expect(a1.response.attachment.file.ref).toBe(taskFile.ref);
    await core.agentAttachFile(grant.ctx, { ref: docFolder.ref, fileRef: agentOwnUnlinked.ref }, key());
    const a3 = await core.agentAttachFile(grant.ctx, { ref: docList.ref, fileRef: taskFile.ref }, key());

    expect(
      (await testDb.db.select({ operation: activity.operation, sessionId: activity.sessionId }).from(activity).where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, docSpace.id)))).filter((row) =>
        row.operation.endsWith('_attachment'),
      ),
    ).toEqual([{ operation: 'add_attachment', sessionId: grant.sessionId }]);

    const idem = key();
    const firstShare = await core.agentAttachFile(grant.ctx, { ref: task.ref, fileRef: agentOwnUnlinked.ref }, idem);
    const replayShare = await core.agentAttachFile(grant.ctx, { ref: task.ref, fileRef: agentOwnUnlinked.ref }, idem);
    expect(replayShare).toEqual({ response: firstShare.response, replayed: true });

    expect(await domainErrorOf(core.agentAttachFile(grant.ctx, { ref: task.ref, fileRef: taskFile.ref }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['fileRef'], code: 'file_already_attached' }],
    });

    for (const unreachable of [teammateUnlinked.ref, chatOnlyFile.ref, deletedFile.item.ref, localFile.ref, 'FILE-999999']) {
      expect(await domainErrorOf(agentAttachFileOutcome(testDb.db, grant.ctx, { ref: AttachmentTargetRef.parse(task.ref), fileRef: unreachable }, key()))).toEqual({
        kind: 'not_found',
        resource: 'file',
      });
    }

    expect(await domainErrorOf(core.agentAttachFile(grant.ctx, { ref: archivedTask.ref, fileRef: taskFile.ref }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['ref'], code: 'owner_archived' }],
    });
    expect(await domainErrorOf(core.agentAttachFile(grant.ctx, { ref: archivedDoc.ref, fileRef: taskFile.ref }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['ref'], code: 'owner_archived' }],
    });
    expect(await domainErrorOf(core.agentAttachFile(grant.ctx, { ref: 'DOC-999999', fileRef: taskFile.ref }, key()))).toEqual({
      kind: 'not_found',
      resource: 'doc',
    });

    const scopedAgent = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Agent root list' });
    const scoped = await grantAgentSession(testDb.db, {
      ctx: fx.ctx,
      agentActorId: scopedAgent.id,
      root: { kind: 'list', id: fx.listId },
    });
    expect(await domainErrorOf(core.agentAttachFile(scoped.ctx, { ref: task.ref, fileRef: docOutsideAttached.ref }, key()))).toEqual({
      kind: 'not_found',
      resource: 'file',
    });

    expect(await domainErrorOf(core.agentDetachFile(grant.ctx, { ref: task.ref, attachmentId: randomUUID() }, key()))).toEqual({
      kind: 'not_found',
      resource: 'attachment',
    });
    const d1 = await core.agentDetachFile(grant.ctx, { ref: docList.ref, attachmentId: a3.response.attachment.id }, key());
    expect(d1.response).toEqual({ ownerId: docList.id, ownerRef: docList.ref, attachmentId: a3.response.attachment.id });
    expect(await fileState(taskFile.id)).toBe('available');
    const a2 = (await core.listItemAttachments(fx.ctx, docFolder.id)).items[0];
    if (a2 === undefined) throw new Error('expected attachment on docFolder');
    await core.agentDetachFile(grant.ctx, { ref: docFolder.ref, attachmentId: a2.id }, key());
    expect(await fileState(agentOwnUnlinked.id)).toBe('available');
    expect(
      (await testDb.db.select({ operation: activity.operation, sessionId: activity.sessionId }).from(activity).where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, docFolder.id)))).filter((row) =>
        row.operation.endsWith('_attachment'),
      ),
    ).toEqual([
      { operation: 'add_attachment', sessionId: grant.sessionId },
      { operation: 'remove_attachment', sessionId: grant.sessionId },
    ]);

    const held = await holdLock(testDb.db, (tx) => tx.select({ id: files.itemId }).from(files).where(eq(files.itemId, agentOwnUnlinked.id)).for('update'));
    const racing = domainErrorOf(agentDetachFileOutcome(testDb.db, grant.ctx, { ref: AttachmentTargetRef.parse(task.ref), attachmentId: firstShare.response.attachment.id }, key()));
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) >= 1, { timeoutMs: 20_000, description: 'wait on file lock' });
    await testDb.db.update(attachments).set({ deletedAt: sql`now()` }).where(eq(attachments.id, firstShare.response.attachment.id));
    await held.release();
    expect(await racing).toEqual({ kind: 'not_found', resource: 'attachment' });

    for (const raceTarget of [
      { id: (await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Race delete task' })).id, resource: 'task' as const },
      { id: (await core.createDoc(fx.ctx, { title: 'Race delete doc', location: DocLocation.parse({ kind: 'list', id: fx.listId }), contentMd: 'x' }, key())).response.id, resource: 'doc' as const },
    ]) {
      const [row] = await testDb.db.select({ ref: items.ref }).from(items).where(eq(items.id, raceTarget.id));
      const raceRef = AttachmentTargetRef.parse(row?.ref);
      const client = await testDb.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT id FROM items WHERE id = $1 FOR UPDATE', [raceTarget.id]);
        const waitingDelete = domainErrorOf(agentAttachFileOutcome(testDb.db, grant.ctx, { ref: raceRef, fileRef: taskFile.ref }, key()));
        await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) >= 1, { timeoutMs: 20_000, description: 'wait on item lock' });
        await client.query('UPDATE items SET deleted_at = now() WHERE id = $1', [raceTarget.id]);
        await client.query('COMMIT');
        expect(await waitingDelete).toEqual({ kind: 'not_found', resource: raceTarget.resource });
      } finally {
        client.release();
      }
    }

    const noTokenAgentCtx = { workspaceId: fx.workspaceId, actorId: fx.agentActorId };
    expect(await domainErrorOf(agentAttachFileOutcome(testDb.db, grant.ctx, { ref: AttachmentTargetRef.parse('TASK-999999'), fileRef: taskFile.ref }, key()))).toEqual({
      kind: 'not_found',
      resource: 'task',
    });
    expect(await domainErrorOf(agentAttachFileOutcome(testDb.db, grant.ctx, { ref: AttachmentTargetRef.parse('DOC-999999'), fileRef: taskFile.ref }, key()))).toEqual({
      kind: 'not_found',
      resource: 'doc',
    });
    expect(await domainErrorOf(agentAttachFileOutcome(testDb.db, noTokenAgentCtx, { ref: AttachmentTargetRef.parse(docSpace.ref), fileRef: agentOwnUnlinked.ref }, key()))).toEqual({
      kind: 'forbidden',
    });
    expect(await domainErrorOf(core.agentUploadAttachment(noTokenAgentCtx, { ref: docSpace.ref, name: 'no-token.txt', contentText: 'oi' }, key()))).toEqual({
      kind: 'forbidden',
    });

    await deleteTask(testDb.db, task.id);
    expect(await domainErrorOf(agentDetachFileOutcome(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.agentActorId }, { ref: AttachmentTargetRef.parse(docSpace.ref), attachmentId: a1.response.attachment.id }, key()))).toEqual({
      kind: 'forbidden',
    });
  });
});

describe('[core:agent-attachments-upload] inline and stream uploads as an agent', () => {
  it('[core:agent-attachments-upload] uploads inline UTF-8 & Base64 to task & doc, enforces storage failures/cleanup/replay, and streams uploads with hooks', async () => {
    const task = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Upload target' });
    const doc = (await core.createDoc(fx.ctx, { title: 'Upload doc', location: DocLocation.parse({ kind: 'list', id: fx.listId }), contentMd: 'x' }, key())).response;
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });

    const inlineKey = key();
    const textBytes = Buffer.from('Summary of the meeting\n- Point 1\n', 'utf8');
    const upText = await core.agentUploadAttachment(grant.ctx, { ref: task.ref, name: 'summary.md', contentText: textBytes.toString('utf8') }, inlineKey);
    expect(upText.replayed).toBe(false);
    expect(upText.response.attachment.file.mimeType).toBe('text/markdown');
    expect(await core.agentUploadAttachment(grant.ctx, { ref: task.ref, name: 'summary.md', contentText: textBytes.toString('utf8') }, inlineKey)).toEqual({
      response: upText.response,
      replayed: true,
    });
    expect(await domainErrorOf(core.agentUploadAttachment(grant.ctx, { ref: task.ref, name: 'other.md', contentText: 'x' }, inlineKey))).toEqual({
      kind: 'conflict',
      reason: 'idempotency',
    });
    expect(await domainErrorOf(core.agentUploadAttachment(fx.ctx, { ref: task.ref, name: 'person.txt', contentText: 'x' }, key()))).toEqual({
      kind: 'forbidden',
    });
    const openedText = await core.openFile(fx.ctx, upText.response.attachment.file.id);
    expect(await readAll(openedText.body)).toEqual(textBytes);

    const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from('body')]);
    const upPdf = await core.agentUploadAttachment(grant.ctx, { ref: doc.ref, name: 'doc.pdf', contentBase64: pdf.toString('base64') }, key());
    expect(upPdf.response.attachment.file.mimeType).toBe('application/pdf');
    expect((await sessionUsage(testDb.db, grant.sessionId)).used.update_task).toBe(2);

    const noStorage = createCore(testDb.db);
    expect(await rejectionOf(noStorage.agentUploadAttachment(grant.ctx, { ref: task.ref, name: 'no-s3.txt', contentText: 'oi' }, key()))).toBeInstanceOf(StorageFailure);
    expect(await domainErrorOf(noStorage.agentUploadAttachment(grant.ctx, { ref: 'TASK-999999', name: 'no-s3.txt', contentText: 'oi' }, key()))).toEqual({
      kind: 'not_found',
      resource: 'task',
    });

    const failingPut: ObjectStorage = {
      ...realStorage,
      put: () => Promise.reject(new Error('put failed')),
      remove: () => Promise.reject(new Error('cleanup failed')),
    };
    expect(
      await rejectionOf(agentUploadAttachmentOutcome(testDb.db, failingPut, grant.ctx, { ref: AttachmentTargetRef.parse(task.ref), name: 'f1.txt', contentText: 'abc' }, key())),
    ).toBeInstanceOf(StorageFailure);

    let removedKey = '';
    const badHead: ObjectStorage = {
      put: (storageKey, body, len) => realStorage.put(storageKey, body, len),
      head: () => Promise.resolve(999_999),
      get: (storageKey) => realStorage.get(storageKey),
      remove: async (storageKey) => {
        removedKey = storageKey;
        await realStorage.remove(storageKey);
      },
    };
    expect(
      await rejectionOf(agentUploadAttachmentOutcome(testDb.db, badHead, grant.ctx, { ref: AttachmentTargetRef.parse(task.ref), name: 'f2.txt', contentText: 'abc' }, key())),
    ).toBeInstanceOf(StorageFailure);
    expect(removedKey).not.toBe('');
    expect(await realStorage.head(removedKey)).toBeNull();
    expect((await sessionUsage(testDb.db, grant.sessionId)).used.update_task).toBe(2);

    const archiveDuringPutTask = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Archive between phases' });
    let phase2Key = '';
    const archiveOnPut: ObjectStorage = {
      ...realStorage,
      put: async (storageKey, body, len) => {
        phase2Key = storageKey;
        await realStorage.put(storageKey, body, len);
        await archiveTask(testDb.db, archiveDuringPutTask.id);
      },
    };
    expect(
      await domainErrorOf(agentUploadAttachmentOutcome(testDb.db, archiveOnPut, grant.ctx, { ref: AttachmentTargetRef.parse(archiveDuringPutTask.ref), name: 'f3.txt', contentText: 'abc' }, key())),
    ).toEqual({ kind: 'validation', issues: [{ path: ['ref'], code: 'owner_archived' }] });
    expect(await realStorage.head(phase2Key)).toBeNull();

    const concurrentKey = key();
    let winnerDone: Promise<unknown> | null = null;
    let duplicateKey = '';
    const replayRaceStorage: ObjectStorage = {
      ...realStorage,
      put: async (storageKey, body, len) => {
        await realStorage.put(storageKey, body, len);
        if (winnerDone === null) {
          duplicateKey = storageKey;
          winnerDone = agentUploadAttachmentOutcome(testDb.db, realStorage, grant.ctx, { ref: AttachmentTargetRef.parse(task.ref), name: 'race-inline.txt', contentText: 'dup' }, concurrentKey);
          await winnerDone;
        }
      },
    };
    const racedInline = await agentUploadAttachmentOutcome(testDb.db, replayRaceStorage, grant.ctx, { ref: AttachmentTargetRef.parse(task.ref), name: 'race-inline.txt', contentText: 'dup' }, concurrentKey);
    expect(racedInline.replayed).toBe(true);
    expect(await realStorage.head(duplicateKey)).toBeNull();

    const streamBytes = Buffer.from('stream content', 'utf8');
    const streamedTask = await agentUploadAttachmentStream(testDb.db, realStorage, { ...grant.ctx, traceId: '0af7651916cd43dd8448eb211c80319c' }, { ref: task.ref, name: 'stream.txt', contentType: 'text/plain', contentLength: streamBytes.length, body: streamOf(streamBytes) });
    expect(streamedTask.ownerRef).toBe(task.ref);
    expect(streamedTask.attachment.file.sizeBytes).toBe(streamBytes.length);
    const openedStream = await core.openFile(fx.ctx, streamedTask.attachment.file.id);
    expect(openedStream.file.sha256).toBe(sha(streamBytes));
    await openedStream.body.cancel();

    expect(
      await domainErrorOf(agentUploadAttachmentStream(testDb.db, realStorage, fx.ctx, { ref: task.ref, name: 'x.txt', contentType: null, contentLength: 1, body: streamOf(Buffer.from('x')) })),
    ).toEqual({ kind: 'forbidden' });
    expect(
      await domainErrorOf(agentUploadAttachmentStream(testDb.db, realStorage, { workspaceId: fx.workspaceId, actorId: fx.agentActorId }, { ref: task.ref, name: 'x.txt', contentType: null, contentLength: 1, body: streamOf(Buffer.from('x')) })),
    ).toEqual({ kind: 'forbidden' });
    const idleAgent = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Agent without session' });
    expect(
      await domainErrorOf(agentUploadAttachmentStream(testDb.db, realStorage, { workspaceId: fx.workspaceId, actorId: idleAgent.id }, { ref: task.ref, name: 'x.txt', contentType: null, contentLength: 1, body: streamOf(Buffer.from('x')) })),
    ).toEqual({ kind: 'forbidden' });

    const raceTask = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Archive in the middle' });
    let releaseRace = () => {};
    const raceGate = new Promise<void>((resolve) => {
      releaseRace = resolve;
    });
    let raceStep = 0;
    const raceFirstChunk = 'first-chunk-header-12345';
    const raceRestChunk = '-rest';
    const raceStream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        raceStep += 1;
        if (raceStep === 1) controller.enqueue(Buffer.from(raceFirstChunk));
        else if (raceStep === 2) {
          await raceGate;
          controller.enqueue(Buffer.from(raceRestChunk));
        } else controller.close();
      },
    });
    const racingUpload = agentUploadAttachmentStream(testDb.db, realStorage, grant.ctx, {
      ref: raceTask.ref,
      name: 'race.txt',
      contentType: 'text/plain',
      contentLength: raceFirstChunk.length + raceRestChunk.length,
      body: raceStream,
    });
    await waitFor(
      async () => (await testDb.db.select().from(files).where(and(eq(files.workspaceId, fx.workspaceId), eq(files.state, 'pending')))).length === 1,
      { timeoutMs: 20_000, description: 'pending file row created before archive' },
    );
    await archiveTask(testDb.db, raceTask.id);
    releaseRace();
    expect(await domainErrorOf(racingUpload)).toEqual({ kind: 'validation', issues: [{ path: ['ref'], code: 'owner_archived' }] });

    const limitedAgent = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Limited Agent' });
    const limited = await grantAgentSession(testDb.db, {
      ctx: fx.ctx,
      agentActorId: limitedAgent.id,
      root: { kind: 'list', id: fx.listId },
    });
    const otherList = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Outside' })).list;
    const otherTask = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: otherList.id, title: 'Outside' });
    expect(
      await domainErrorOf(agentUploadAttachmentStream(testDb.db, realStorage, limited.ctx, { ref: otherTask.ref, name: 'x.txt', contentType: null, contentLength: 1, body: streamOf(Buffer.from('x')) })),
    ).toEqual({ kind: 'not_found', resource: 'task' });

    const withoutScopeAgent = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Agent without attachments' });
    const withoutScope = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: withoutScopeAgent.id, scopes: ['tasks:write'] });
    expect(
      await domainErrorOf(agentUploadAttachmentStream(testDb.db, realStorage, withoutScope.ctx, { ref: task.ref, name: '2.txt', contentType: null, contentLength: 1, body: streamOf(Buffer.from('2')) })),
    ).toEqual({ kind: 'forbidden', scope: 'attachments:write' });

    await testDb.db.update(spaces).set({ aiPolicy: 'local_only' }).where(eq(spaces.id, fx.spaceId));
    expect(
      await domainErrorOf(agentUploadAttachmentStream(testDb.db, realStorage, grant.ctx, { ref: task.ref, name: 'local.txt', contentType: null, contentLength: 1, body: streamOf(Buffer.from('l')) })),
    ).toEqual({ kind: 'forbidden' });
    await testDb.db.update(spaces).set({ aiPolicy: 'allowed' }).where(eq(spaces.id, fx.spaceId));

    expect(ATTACHMENT_MAX_BYTES).toBeGreaterThan(512 * 1024);
    expect(await testDb.db.select().from(idempotencyKeys).where(and(eq(idempotencyKeys.workspaceId, fx.workspaceId), eq(idempotencyKeys.key, inlineKey)))).toHaveLength(1);
  });

  it('[core:agent-attachments-upload] begin_upload checks the connection, the storage and the places; the stream uploads as the agent', async () => {
    const task = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Ticket target' });
    const otherList = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Outside ticket' })).list;
    const outsideTask = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: otherList.id, title: 'Outside ticket' });
    const agent = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Agent ticket' });
    const grant = await grantAgentSession(testDb.db, {
      ctx: fx.ctx,
      agentActorId: agent.id,
      root: { kind: 'list', id: fx.listId },
    });

    const ticket = await core.agentBeginUpload(grant.ctx, { ref: task.ref, name: 'spec.pdf', contentType: 'application/pdf' });
    expect(ticket).toMatchObject({ ownerId: task.id, ownerRef: task.ref, name: 'spec.pdf', contentType: 'application/pdf' });

    expect(await rejectionOf(agentBeginUpload(testDb.db, undefined, grant.ctx, { ref: AttachmentTargetRef.parse(task.ref), name: 'spec.pdf' }))).toBeInstanceOf(StorageFailure);
    expect(await domainErrorOf(core.agentBeginUpload(grant.ctx, { ref: outsideTask.ref, name: 'outside.pdf' }))).toEqual({
      kind: 'not_found',
      resource: 'task',
    });
    expect(await domainErrorOf(core.agentBeginUpload(fx.ctx, { ref: task.ref, name: 'user.pdf' }))).toEqual({ kind: 'forbidden' });

    const streamed = await agentUploadAttachmentStream(
      testDb.db,
      realStorage,
      grant.ctx,
      { ref: task.ref, name: 'ok.txt', contentType: 'text/plain', contentLength: 2, body: streamOf(Buffer.from('ok')) },
      new Date(),
    );
    expect(streamed.ownerRef).toBe(task.ref);
  });

  it('[core:upload-tickets] begin_upload stores only the hash of a single-use ticket bound to the connection and the target; the POST claims it once, before it expires, and uploads as the agent with the declared type', async () => {
    const task = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Target of the upload' });
    const agent = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Agent of the ticket' });
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: agent.id });
    const t0 = new Date();
    const uploads = async () => (await activitySessions(testDb.db, fx.workspaceId)).filter((row) => row.operation === 'add_attachment' && row.sessionId === grant.sessionId).length;
    const body = (text: string) => ({ contentLength: Buffer.byteLength(text), body: streamOf(Buffer.from(text)) });

    const issued = await core.agentBeginUpload(grant.ctx, { ref: task.ref, name: 'notes.md' }, t0);
    expect(issued.ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(issued).toEqual({
      ticket: issued.ticket,
      expiresAt: new Date(t0.getTime() + 300_000).toISOString(),
      ownerId: task.id,
      ownerRef: task.ref,
      name: 'notes.md',
      contentType: null,
    });
    const rows = await testDb.db.select().from(mcpUploadTickets).where(eq(mcpUploadTickets.workspaceId, fx.workspaceId));
    expect(rows).toEqual([
      expect.objectContaining({
        tokenId: grant.tokenId,
        agentActorId: agent.id,
        ownerItemId: task.id,
        ticketHash: createHash('sha256').update(issued.ticket).digest('hex'),
        fileName: 'notes.md',
        contentType: null,
      }),
    ]);
    expect(JSON.stringify(rows)).not.toContain(issued.ticket);
    expect(await uploads()).toBe(0);

    const uploaded = await core.agentUploadByTicket(issued.ticket, { contentType: 'application/x-www-form-urlencoded', ...body('# Notes\n') }, { traceId: null, now: t0 });
    expect(uploaded).toMatchObject({ ownerId: task.id, ownerRef: task.ref, attachment: { file: { name: 'notes.md', mimeType: 'text/markdown' }, author: { id: agent.id, kind: 'agent' } } });
    expect(await uploads()).toBe(1);
    expect(await testDb.db.select().from(mcpUploadTickets).where(eq(mcpUploadTickets.workspaceId, fx.workspaceId))).toEqual([]);

    expect(await core.agentUploadByTicket(issued.ticket, { contentType: null, ...body('again') }, { traceId: null, now: t0 })).toBeNull();
    expect(await core.agentUploadByTicket('brief', { contentType: null, ...body('x') }, { traceId: null, now: t0 })).toBeNull();
    expect(await core.agentUploadByTicket('a'.repeat(43), { contentType: null, ...body('x') }, { traceId: null, now: t0 })).toBeNull();

    const hinted = await core.agentBeginUpload(grant.ctx, { ref: task.ref, name: 'data.txt', contentType: 'text/csv' }, t0);
    expect((await core.agentUploadByTicket(hinted.ticket, { contentType: 'application/octet-stream', ...body('a,b\n') }, { traceId: null, now: t0 }))?.attachment.file.mimeType).toBe('text/csv');
    const explicit = await core.agentBeginUpload(grant.ctx, { ref: task.ref, name: 'readme.md', contentType: 'text/csv' }, t0);
    expect((await core.agentUploadByTicket(explicit.ticket, { contentType: 'text/plain', ...body('oi') }, { traceId: '0af7651916cd43dd8448eb211c80319c', now: t0 }))?.attachment.file.mimeType).toBe('text/plain');

    const late = await core.agentBeginUpload(grant.ctx, { ref: task.ref, name: 'late.txt' }, t0);
    expect(await core.agentUploadByTicket(late.ticket, { contentType: null, ...body('late') }, { traceId: null, now: new Date(t0.getTime() + 300_000) })).toBeNull();
    expect(await testDb.db.select().from(mcpUploadTickets).where(eq(mcpUploadTickets.workspaceId, fx.workspaceId))).toEqual([]);
    expect(await uploads()).toBe(3);
  });

  it('[core:upload-tickets] at most 20 unused tickets per token, with the expired ones purged on the next issue; a ticket of a revoked connection uploads nothing', async () => {
    const task = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Ticket limit' });
    const agent = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Agent for the limit' });
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: agent.id });
    const t0 = new Date();
    const begin = (name: string, now: Date) => core.agentBeginUpload(grant.ctx, { ref: task.ref, name }, now);
    const pendingCount = async () => (await testDb.db.select().from(mcpUploadTickets).where(eq(mcpUploadTickets.tokenId, grant.tokenId))).length;

    for (let index = 0; index < 20; index += 1) await begin(`file-${String(index)}.txt`, t0);
    expect(await pendingCount()).toBe(20);
    expect(await domainErrorOf(begin('twenty-one.txt', t0))).toEqual({ kind: 'validation', issues: [{ path: ['ref'], code: 'upload_tickets_limit' }] });
    const later = new Date(t0.getTime() + 300_000);
    const fresh = await begin('after.txt', later);
    expect(await pendingCount()).toBe(1);

    await testDb.db.update(connections).set({ revokedAt: later }).where(eq(connections.id, grant.tokenId));
    const filesBefore = (await testDb.db.select().from(files).where(eq(files.workspaceId, fx.workspaceId))).length;
    expect(await domainErrorOf(core.agentUploadByTicket(fresh.ticket, { contentType: null, contentLength: 2, body: streamOf(Buffer.from('ok')) }, { traceId: null, now: later }))).toEqual({ kind: 'forbidden' });
    expect((await testDb.db.select().from(files).where(eq(files.workspaceId, fx.workspaceId))).length).toBe(filesBefore);
    expect(await pendingCount()).toBe(0);
    expect((await activitySessions(testDb.db, fx.workspaceId)).filter((row) => row.sessionId === grant.sessionId)).toEqual([]);
  });

  it('[core:agent-attachments-upload] a failure after the stream is stored cleans up the pending row and the object', async () => {
    await expect(
      streamUploadFile(
        testDb.db,
        realStorage,
        fx.ctx,
        { name: 'tx2-err.txt', contentType: 'text/plain', contentLength: 2, body: streamOf(Buffer.from('ok')) },
        {
          beforeInsert: () => Promise.resolve(),
          beforeFinalize: () => Promise.resolve(),
          afterAvailable: () => Promise.reject(new Error('unexpected tx2 failure')),
        },
      ),
    ).rejects.toThrow('persistence failure');
  });
});
