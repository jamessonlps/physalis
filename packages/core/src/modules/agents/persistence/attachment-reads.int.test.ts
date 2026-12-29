import { AttachmentTargetRef, DocLocation, MCP_DOWNLOAD_TICKET_TTL_SECONDS, type AgentDownloadTicket } from '@physalis/contracts';
import { attachments, chunks, items, connectionPlaces, connections, mcpDownloadTickets, projectionState } from '@physalis/db';
import { ALLOWED_ATTRIBUTES, SPAN_NAMES } from '@physalis/telemetry';
import {
  createAgentActor,
  createChatConversation,
  createCoreFixture,
  endSession,
  createList,
  createTaskViaCore,
  createUserActor,
  grantAgentSession,
  insertFileRow,
  openTestDb,
  sessionUsage,
  startTestS3,
  type AgentGrant,
  type CoreFixture,
  type RunningTestS3,
  type TestDb,
} from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { and, eq, sql } from 'drizzle-orm';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { DomainFailure, StorageFailure } from '../../../shared/domain/index.ts';
import { extractWorkspace } from '../../brain/index.ts';
import { cleanupFiles, createObjectStorage, type ObjectStorage, type StorageConfig } from '../../files/index.ts';
import { agentBeginDownload, agentDownloadByTicket } from './attachment-reads.ts';
import { agentAttachFileOutcome } from './attachment-writes.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let s3: RunningTestS3;
let core: ApiCore;
let storageConfig: StorageConfig;
let realStorage: ObjectStorage;
let fx: CoreFixture;
let fileSeq = 5000;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  [testDb, s3] = await Promise.all([openTestDb({ max: 30 }), startTestS3()]);
  storageConfig = { endpoint: s3.endpoint, bucket: s3.bucket, accessKeyId: s3.app.accessKeyId, secretAccessKey: s3.app.secretAccessKey, region: s3.region, retryDelaysMs: [100, 300] };
  realStorage = createObjectStorage(storageConfig);
  core = createCore(testDb.db, { storage: storageConfig });
}, 360_000);

afterAll(async () => {
  await testDb.dispose();
  await s3.stop();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  exporter.reset();
  fx = await createCoreFixture(testDb.db, 'Workspace for attachments readings');
});

afterEach(() => {
  exporter.reset();
});

const key = () => randomUUID();
const nextFileRef = () => `FILE-${String(++fileSeq)}`;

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

function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  for await (const part of stream) parts.push(part);
  return Buffer.concat(parts);
}

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function spyStorage(): { readonly storage: ObjectStorage; readonly gets: string[]; readonly cancelled: () => number } {
  const gets: string[] = [];
  let cancelled = 0;
  const storage: ObjectStorage = {
    put: (objectKey, body, length) => realStorage.put(objectKey, body, length),
    head: (objectKey) => realStorage.head(objectKey),
    remove: (objectKey) => realStorage.remove(objectKey),
    get: async (objectKey) => {
      gets.push(objectKey);
      const object = await realStorage.get(objectKey);
      const reader = object.body.getReader();
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const next = await reader.read();
          if (next.done) controller.close();
          else controller.enqueue(next.value);
        },
        async cancel(reason) {
          cancelled += 1;
          await reader.cancel(reason);
        },
      });
      return { ...object, body };
    },
  };
  return { storage, gets, cancelled: () => cancelled };
}

async function newTask(listId: string = fx.listId, title = 'Task with attachment') {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId, title });
}

async function sendFile(name: string, bytes: Uint8Array, contentType: string | null, ownerId?: string) {
  const file = await core.uploadFile(fx.ctx, { name, contentType, contentLength: bytes.length, body: streamOf(bytes) });
  let attachmentId: string | null = null;
  if (ownerId !== undefined) attachmentId = (await core.addAttachment(fx.ctx, ownerId, { fileId: file.id }, key())).response.id;
  return { file, attachmentId };
}

type OwnerType = 'task' | 'doc' | 'chat';

async function seedFile(
  workspaceId: string,
  name: string,
  authorActorId: string,
  owners: readonly { readonly id: string; readonly type: OwnerType }[] = [],
  state: 'pending' | 'available' | 'deleted' = 'available',
) {
  const { item } = await insertFileRow(testDb.db, {
    workspaceId,
    authorActorId,
    title: name,
    ref: nextFileRef(),
    state,
    ...(state === 'available' ? { availableAt: new Date(), sizeBytes: 64, sha256: 'a'.repeat(64) } : state === 'deleted' ? { sizeBytes: 64, sha256: 'a'.repeat(64) } : {}),
  });
  for (const owner of owners) {
    await testDb.db.insert(attachments).values({ workspaceId, ownerItemId: owner.id, ownerItemType: owner.type, fileItemId: item.id, authorActorId });
  }
  return item;
}

async function agentOf(name: string): Promise<AgentGrant> {
  const actor = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name });
  return grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: actor.id });
}

const tokenTickets = (tokenId: string) => testDb.db.select().from(mcpDownloadTickets).where(eq(mcpDownloadTickets.tokenId, tokenId));

describe('[core:file-reach-rule] what file the agent reaches is one rule for attach_file, begin_download and read_attachment', () => {
  it('[core:file-reach-rule] the same table of cases gives the same answer in the three: reachable ones come, everything else is not_found of a file', async () => {
    const other = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Another list' });
    const inside = await newTask(fx.listId, 'Inside the root');
    const target = await newTask(fx.listId, 'Target of the attachment');
    const outside = await newTask(other.list.id, 'Outside the root');
    const archived = await newTask(fx.listId, 'Archived one');
    const trashed = await newTask(fx.listId, 'In the trash');
    const docInside = (await core.createDoc(fx.ctx, { title: 'Doc inside', location: DocLocation.parse({ kind: 'list', id: fx.listId }), contentMd: 'a' }, key())).response;
    const localSpace = (await core.createSpace(fx.ctx, { name: 'Local only' }, key())).response;
    await core.setSpaceAiPolicy(fx.ctx, localSpace.id, { aiPolicy: 'local_only' }, key());
    const localDoc = (await core.createDoc(fx.ctx, { title: 'Confidential doc', location: DocLocation.parse({ kind: 'space', id: localSpace.id }), contentMd: 'x' }, key())).response;
    const { item: chat } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, title: 'Chat' });
    await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, archived.id));
    await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, trashed.id));
    const foreign = await createCoreFixture(testDb.db, 'Another workspace');
    const foreignTask = await createTaskViaCore(testDb.db, { workspaceId: foreign.workspaceId, actorId: foreign.actorId, listId: foreign.listId, title: 'From other' });

    const grant = await grantAgentSession(testDb.db, {
      ctx: fx.ctx,
      agentActorId: fx.agentActorId,
      root: { kind: 'list', id: fx.listId },
    });

    const reachable = {
      'a task inside the root': await seedFile(fx.workspaceId, 'task.pdf', fx.actorId, [{ id: inside.id, type: 'task' }]),
      'a doc inside the root': await seedFile(fx.workspaceId, 'doc.pdf', fx.actorId, [{ id: docInside.id, type: 'doc' }]),
      'an orphan created by the agent': await seedFile(fx.workspaceId, 'orphan-of-the-agent.pdf', fx.agentActorId),
    };
    const notFound = {
      'a task outside the root': await seedFile(fx.workspaceId, 'outside.pdf', fx.actorId, [{ id: outside.id, type: 'task' }]),
      'an archived owner': await seedFile(fx.workspaceId, 'archived.pdf', fx.actorId, [{ id: archived.id, type: 'task' }]),
      'an owner in the trash': await seedFile(fx.workspaceId, 'trash.pdf', fx.actorId, [{ id: trashed.id, type: 'task' }]),
      'a link in a local-only space, even with another link that is visible': await seedFile(fx.workspaceId, 'confidential.pdf', fx.actorId, [
        { id: inside.id, type: 'task' },
        { id: localDoc.id, type: 'doc' },
      ]),
      'only in the conversation of a person': await seedFile(fx.workspaceId, 'conversation.pdf', fx.actorId, [{ id: chat.id, type: 'chat' }]),
      'an orphan created by a person': await seedFile(fx.workspaceId, 'orphan-of-the-person.pdf', fx.actorId),
      'a pending file': await seedFile(fx.workspaceId, 'pending.pdf', fx.agentActorId, [{ id: inside.id, type: 'task' }], 'pending'),
      'a deleted file': await seedFile(fx.workspaceId, 'deleted.pdf', fx.agentActorId, [{ id: inside.id, type: 'task' }], 'deleted'),
      'a file of another workspace': await seedFile(foreign.workspaceId, 'foreign.pdf', foreign.actorId, [{ id: foreignTask.id, type: 'task' }]),
    };
    const notAFile = { 'an id that is not a file (the task)': inside.id, 'an id that does not exist': randomUUID(), 'a ref that does not exist': 'FILE-999999' };

    const refusals = async (locator: string): Promise<unknown[]> => {
      const settled = await Promise.allSettled([
        core.agentBeginDownload(grant.ctx, { fileRef: locator }),
        core.agentReadFileText(grant.ctx, { fileRef: locator }),
        agentAttachFileOutcome(testDb.db, grant.ctx, { ref: AttachmentTargetRef.parse(target.ref), fileRef: locator }, key()),
      ]);
      return settled.map((result): unknown => {
        if (result.status === 'fulfilled') return 'answered';
        const reason: unknown = result.reason;
        return reason instanceof DomainFailure ? reason.error : reason;
      });
    };

    for (const [name, file] of Object.entries(reachable)) {
      for (const locator of [file.ref, file.id]) {
        const [begun, read] = [await core.agentBeginDownload(grant.ctx, { fileRef: locator }), await core.agentReadFileText(grant.ctx, { fileRef: locator })];
        expect(begun.file, name).toMatchObject({ id: file.id, ref: file.ref, name: file.title, sizeBytes: 64 });
        expect(read.file, name).toEqual(begun.file);
        expect(read.extraction, name).toBe('pending');
      }
      const attached = await agentAttachFileOutcome(testDb.db, grant.ctx, { ref: AttachmentTargetRef.parse(target.ref), fileRef: file.ref }, key());
      expect(attached.response.attachment.file.id, name).toBe(file.id);
    }
    const missing = { kind: 'not_found', resource: 'file' };
    for (const [name, locator] of [...Object.entries(notFound).flatMap(([name, file]) => [[`${name} (ref)`, file.ref], [`${name} (id)`, file.id]] as const), ...Object.entries(notAFile)]) {
      expect(await refusals(locator), name).toEqual([missing, missing, missing]);
    }
    expect(await tokenTickets(grant.tokenId)).toHaveLength(Object.keys(reachable).length * 2);
  });

  it('[core:file-reach-rule] a person (no token) and an agent of another token are not the agent: forbidden, and a token with the whole workspace sees what the narrow one does not', async () => {
    const other = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Another list' });
    const outside = await newTask(other.list.id, 'Outside the root');
    const file = await seedFile(fx.workspaceId, 'outside.pdf', fx.actorId, [{ id: outside.id, type: 'task' }]);
    expect(await domainErrorOf(core.agentBeginDownload(fx.ctx, { fileRef: file.ref }))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.agentReadFileText(fx.ctx, { fileRef: file.ref }))).toEqual({ kind: 'forbidden' });
    const noToken = { workspaceId: fx.workspaceId, actorId: fx.agentActorId };
    expect(await domainErrorOf(core.agentBeginDownload(noToken, { fileRef: file.ref }))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.agentReadFileText(noToken, { fileRef: file.ref }))).toEqual({ kind: 'forbidden' });
    const wide = await agentOf('Broad Agent');
    expect((await core.agentBeginDownload(wide.ctx, { fileRef: file.ref })).file.id).toBe(file.id);
    expect((await core.agentReadFileText(wide.ctx, { fileRef: file.ref })).file.id).toBe(file.id);
  });
});

describe('[core:download-tickets] begin_download and the single-use download', () => {
  it('[core:download-tickets] the emission stores only the hash, bound to the token, the agent and the file, expires in 5 minutes, enters no work period', async () => {
    const grant = await agentOf('Agent of the ticket');
    const task = await newTask();
    const { file } = await sendFile('report.txt', Buffer.from('content'), 'text/plain', task.id);
    const t0 = new Date();
    await endSession(core, fx.ctx, grant.sessionId, t0);

    const issued = await core.agentBeginDownload(grant.ctx, { fileRef: file.ref }, t0);

    expect(issued.ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(issued.expiresAt).toBe(new Date(t0.getTime() + MCP_DOWNLOAD_TICKET_TTL_SECONDS * 1000).toISOString());
    expect(MCP_DOWNLOAD_TICKET_TTL_SECONDS).toBe(300);
    expect(issued.file).toEqual({ id: file.id, ref: file.ref, name: 'report.txt', mimeType: 'text/plain', sizeBytes: Buffer.byteLength('content') });
    const rows = await tokenTickets(grant.tokenId);
    expect(rows).toEqual([
      expect.objectContaining({ workspaceId: fx.workspaceId, tokenId: grant.tokenId, agentActorId: grant.ctx.actorId, fileItemId: file.id, ticketHash: sha(Buffer.from(issued.ticket)), expiresAt: new Date(t0.getTime() + 300_000) }),
    ]);
    expect(JSON.stringify(rows)).not.toContain(issued.ticket);
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(['agentActorId', 'createdAt', 'expiresAt', 'fileItemId', 'id', 'ticketHash', 'tokenId', 'workspaceId']);
    expect((await sessionUsage(testDb.db, grant.sessionId)).used.update_task).toBe(0);
    expect((await sessionUsage(testDb.db, grant.sessionId)).endedAt).not.toBeNull();
  });

  it('[core:download-tickets] the expired tickets of the token leave on the next emission; the 21st gives download_tickets_limit and another token has its own ceiling', async () => {
    const grant = await agentOf('Agent for the limit');
    const task = await newTask();
    const { file } = await sendFile('limit.txt', Buffer.from('x'), 'text/plain', task.id);
    const t0 = new Date();
    for (let index = 0; index < 20; index += 1) await core.agentBeginDownload(grant.ctx, { fileRef: file.ref }, t0);
    expect(await tokenTickets(grant.tokenId)).toHaveLength(20);
    expect(await domainErrorOf(core.agentBeginDownload(grant.ctx, { fileRef: file.ref }, t0))).toEqual({ kind: 'validation', issues: [{ path: ['fileRef'], code: 'download_tickets_limit' }] });
    const other = await agentOf('Another agent');
    await core.agentBeginDownload(other.ctx, { fileRef: file.ref }, t0);
    expect(await tokenTickets(other.tokenId)).toHaveLength(1);
    await core.agentBeginDownload(grant.ctx, { fileRef: file.ref }, new Date(t0.getTime() + 300_000));
    expect(await tokenTickets(grant.tokenId)).toHaveLength(1);
    expect(await tokenTickets(other.tokenId)).toHaveLength(1);
  }, 120_000);

  it('[core:download-tickets] 25 concurrent emissions of the same token leave at most 20 tickets: 20 are minted and 5 refused', async () => {
    const grant = await agentOf('Concurrent Agent');
    const task = await newTask();
    const { file } = await sendFile('concurrent.txt', Buffer.from('x'), 'text/plain', task.id);
    const t0 = new Date();
    const results = await Promise.allSettled(Array.from({ length: 25 }, () => core.agentBeginDownload(grant.ctx, { fileRef: file.ref }, t0)));
    const minted = results.filter((result): result is PromiseFulfilledResult<AgentDownloadTicket> => result.status === 'fulfilled');
    const refused = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    expect(minted).toHaveLength(20);
    expect(refused).toHaveLength(5);
    for (const result of refused) {
      expect(result.reason).toBeInstanceOf(DomainFailure);
      expect(result.reason instanceof DomainFailure ? result.reason.error : null).toEqual({ kind: 'validation', issues: [{ path: ['fileRef'], code: 'download_tickets_limit' }] });
    }
    expect(await tokenTickets(grant.tokenId)).toHaveLength(20);
    expect(new Set(minted.map((result) => result.value.ticket)).size).toBe(20);
  }, 120_000);

  it('[core:download-tickets] the redeem streams the bytes that were sent (sha256), once: the second try, and a malformed or unknown ticket, are null', async () => {
    const grant = await agentOf('Redeem Agent');
    const task = await newTask();
    const bytes = randomBytes(300 * 1024);
    const { file } = await sendFile('data.bin', bytes, 'application/octet-stream', task.id);
    const t0 = new Date();
    const issued = await core.agentBeginDownload(grant.ctx, { fileRef: file.ref }, t0);

    const download = await core.agentDownloadByTicket(issued.ticket, { traceId: null, now: t0 });
    expect(download?.file).toEqual(issued.file);
    expect(sha(await readAll(download?.body ?? streamOf(new Uint8Array())))).toBe(sha(bytes));
    expect(await tokenTickets(grant.tokenId)).toEqual([]);
    expect(await core.agentDownloadByTicket(issued.ticket, { traceId: null, now: t0 })).toBeNull();
    expect(await core.agentDownloadByTicket('brief', { traceId: null, now: t0 })).toBeNull();
    expect(await core.agentDownloadByTicket(`${'a'.repeat(42)}+`, { traceId: null, now: t0 })).toBeNull();
    expect(await core.agentDownloadByTicket('a'.repeat(43), { traceId: null, now: t0 })).toBeNull();
  });

  it('[core:download-tickets] two concurrent redeems of the same ticket: only one receives the file', async () => {
    const grant = await agentOf('Agent of the race');
    const task = await newTask();
    const bytes = randomBytes(64 * 1024);
    const { file } = await sendFile('race.bin', bytes, 'application/octet-stream', task.id);
    const t0 = new Date();
    const issued = await core.agentBeginDownload(grant.ctx, { fileRef: file.ref }, t0);

    const [first, second] = await Promise.all([
      core.agentDownloadByTicket(issued.ticket, { traceId: null, now: t0 }),
      core.agentDownloadByTicket(issued.ticket, { traceId: null, now: t0 }),
    ]);

    expect([first, second].filter((download) => download !== null)).toHaveLength(1);
    const winner = first ?? second;
    expect(sha(await readAll(winner?.body ?? streamOf(new Uint8Array())))).toBe(sha(bytes));
  });

  it('[core:download-tickets] an expired ticket is null (at the deadline itself) and is consumed; storage is not asked', async () => {
    const grant = await agentOf('Agent with deadline');
    const task = await newTask();
    const { file } = await sendFile('deadline.txt', Buffer.from('deadline'), 'text/plain', task.id);
    const spy = spyStorage();
    const t0 = new Date();
    const early = await core.agentBeginDownload(grant.ctx, { fileRef: file.ref }, t0);
    const late = await core.agentBeginDownload(grant.ctx, { fileRef: file.ref }, t0);
    expect(await agentDownloadByTicket(testDb.db, spy.storage, late.ticket, { traceId: null, now: new Date(t0.getTime() + 300_000) })).toBeNull();
    expect(await agentDownloadByTicket(testDb.db, spy.storage, early.ticket, { traceId: null, now: new Date(t0.getTime() + 299_999) })).not.toBeNull();
    expect(await tokenTickets(grant.tokenId)).toEqual([]);
    expect(spy.gets).toHaveLength(1);
  });

  it('[core:download-tickets] a connection revoked, expired or whose creator left, after the emission, gives null without opening the storage; the ticket is spent', async () => {
    const spy = spyStorage();
    const now = new Date();
    const scenarios: [string, number, (tokenId: string) => Promise<unknown>][] = [
      ['revoked', 0, (tokenId) => testDb.db.update(connections).set({ revokedAt: now }).where(eq(connections.id, tokenId))],
      ['expired', 120_000, (tokenId) => testDb.db.update(connections).set({ expiresAt: new Date(now.getTime() + 60_000) }).where(eq(connections.id, tokenId))],
      [
        'creator left the workspace',
        0,
        async (tokenId) => {
          const { user } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId });
          await testDb.db.update(connections).set({ createdByUserId: user.id }).where(eq(connections.id, tokenId));
        },
      ],
    ];
    for (const [name, afterMs, change] of scenarios) {
      const fresh = await createCoreFixture(testDb.db, `Workspace of the token ${name}`);
      const freshCore = createCore(testDb.db, { storage: storageConfig });
      const freshTask = await createTaskViaCore(testDb.db, { workspaceId: fresh.workspaceId, actorId: fresh.actorId, listId: fresh.listId, title: 'T' });
      const sent = await freshCore.uploadFile(fresh.ctx, { name: 'token.txt', contentType: 'text/plain', contentLength: 5, body: streamOf(Buffer.from('token')) });
      await freshCore.addAttachment(fresh.ctx, freshTask.id, { fileId: sent.id }, key());
      const grant = await grantAgentSession(testDb.db, { ctx: fresh.ctx, agentActorId: fresh.agentActorId });
      const issued = await freshCore.agentBeginDownload(grant.ctx, { fileRef: sent.ref }, now);
      await change(grant.tokenId);
      expect(await agentDownloadByTicket(testDb.db, spy.storage, issued.ticket, { traceId: null, now: new Date(now.getTime() + afterMs) }), name).toBeNull();
      expect(spy.gets, name).toEqual([]);
      expect(await testDb.db.select().from(mcpDownloadTickets).where(eq(mcpDownloadTickets.workspaceId, fresh.workspaceId)), name).toEqual([]);
    }
  }, 120_000);

  it('[core:download-tickets] a file that stopped being reachable (the person detached it, or the places of the connection changed) is not_found of a file, without opening the storage', async () => {
    const spy = spyStorage();
    const other = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Another list' });
    const task = await newTask();
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, root: { kind: 'list', id: fx.listId } });
    const detached = await sendFile('detached.txt', Buffer.from('one'), 'text/plain', task.id);
    const moved = await sendFile('root.txt', Buffer.from('two'), 'text/plain', task.id);
    const t0 = new Date();
    const ticketOfDetached = await core.agentBeginDownload(grant.ctx, { fileRef: detached.file.ref }, t0);
    const ticketOfMoved = await core.agentBeginDownload(grant.ctx, { fileRef: moved.file.ref }, t0);

    await core.removeAttachment(fx.ctx, task.id, detached.attachmentId ?? '', key());
    expect(await domainErrorOf(agentDownloadByTicket(testDb.db, spy.storage, ticketOfDetached.ticket, { traceId: null, now: t0 }))).toEqual({ kind: 'not_found', resource: 'file' });

    await testDb.db.update(connectionPlaces).set({ listId: other.list.id }).where(eq(connectionPlaces.connectionId, grant.tokenId));
    expect(await domainErrorOf(agentDownloadByTicket(testDb.db, spy.storage, ticketOfMoved.ticket, { traceId: null, now: t0 }))).toEqual({ kind: 'not_found', resource: 'file' });
    expect(spy.gets).toEqual([]);
    expect(await tokenTickets(grant.tokenId)).toEqual([]);
  });

  it('[core:download-tickets] storage off at the emission is a StorageFailure and mints nothing; a size that differs from the stored one is a StorageFailure with the body cancelled', async () => {
    const grant = await agentOf('Storage Agent');
    const task = await newTask();
    const { file } = await sendFile('size.txt', Buffer.from('0123456789'), 'text/plain', task.id);
    const t0 = new Date();
    const off = await rejectionOf(agentBeginDownload(testDb.db, undefined, grant.ctx, { fileRef: file.ref }, t0));
    expect(off).toBeInstanceOf(StorageFailure);
    expect(off instanceof StorageFailure ? off.kind : null).toBe('unavailable');
    expect(await tokenTickets(grant.tokenId)).toEqual([]);

    const issued = await core.agentBeginDownload(grant.ctx, { fileRef: file.ref }, t0);
    await testDb.pool.query('UPDATE files SET size_bytes = size_bytes + 1 WHERE item_id = $1', [file.id]);
    const spy = spyStorage();
    const mismatch = await rejectionOf(agentDownloadByTicket(testDb.db, spy.storage, issued.ticket, { traceId: null, now: t0 }));
    expect(mismatch).toBeInstanceOf(StorageFailure);
    expect(mismatch instanceof StorageFailure ? mismatch.kind : null).toBe('unavailable');
    expect(spy.gets).toHaveLength(1);
    expect(spy.cancelled()).toBe(1);
    expect(await core.agentDownloadByTicket(issued.ticket, { traceId: null, now: t0 })).toBeNull();
    const again = await core.agentBeginDownload(grant.ctx, { fileRef: file.ref }, t0);
    const offAtRedeem = await rejectionOf(agentDownloadByTicket(testDb.db, undefined, again.ticket, { traceId: null, now: t0 }));
    expect(offAtRedeem instanceof StorageFailure ? offAtRedeem.kind : null).toBe('unavailable');
  });

  it('[core:download-tickets] the real file cleanup (the worker\'s) deletes a file nobody links and its tickets go with it', async () => {
    const grant = await agentOf('Cleanup Agent');
    const orphan = await seedFile(fx.workspaceId, 'loose-from-the-agent.txt', grant.ctx.actorId);
    const t0 = new Date();
    const issued = await core.agentBeginDownload(grant.ctx, { fileRef: orphan.ref }, t0);
    expect(issued.file.id).toBe(orphan.id);
    expect(await tokenTickets(grant.tokenId)).toHaveLength(1);

    const later = new Date(t0.getTime() + 7 * 60 * 60_000);
    const cleaned = await cleanupFiles(testDb.db, realStorage, fx.workspaceId, later);

    expect(cleaned).toEqual({ removed: 1, failed: 0 });
    expect(await tokenTickets(grant.tokenId)).toEqual([]);
    expect(await testDb.pool.query('SELECT 1 FROM files WHERE item_id = $1', [orphan.id])).toMatchObject({ rowCount: 0 });
    expect(await core.agentDownloadByTicket(issued.ticket, { traceId: null, now: t0 })).toBeNull();
  });

  it('[core:download-tickets] the ticket never reaches a span: the spans of the emission and of the redeem carry only allowed attributes and no secret', async () => {
    const grant = await agentOf('telemetry Agent');
    const task = await newTask();
    const { file } = await sendFile('telemetry.txt', Buffer.from('secret'), 'text/plain', task.id);
    const t0 = new Date();
    exporter.reset();
    const issued = await core.agentBeginDownload(grant.ctx, { fileRef: file.ref }, t0);
    await core.agentDownloadByTicket(issued.ticket, { traceId: null, now: t0 });
    await core.agentDownloadByTicket(issued.ticket, { traceId: null, now: t0 });
    const spans = exporter.getFinishedSpans();
    const opens = spans.filter((span) => span.name === SPAN_NAMES.fileOpen);
    expect(opens.length).toBeGreaterThanOrEqual(2);
    for (const span of spans) {
      for (const attribute of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(attribute), attribute).toBe(true);
    }
    expect(JSON.stringify(spans.map((span) => ({ name: span.name, attributes: span.attributes, events: span.events })))).not.toContain(issued.ticket);
  });
});

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);
const quietLog = { info: () => undefined, warn: () => undefined, error: () => undefined };
const EXTRACTION_SPACES = { embedding: undefined, log: quietLog } as const;

describe('[core:file-text-read] read_attachment reads the text the Brain published', () => {
  it('[core:file-text-read] a Markdown and a text file linked to a task are pending before the extraction and, after it, read as the extracted text with no chunk header', async () => {
    const grant = await agentOf('Reader Agent');
    const task = await newTask();
    const markdown = 'First paragraph of the report.\n\nSecond paragraph, with accents: naïve, façade.\n\nThird and last.';
    const plain = 'Single line of the text file.';
    const md = await sendFile('report.md', Buffer.from(markdown), 'text/markdown', task.id);
    const txt = await sendFile('notes.txt', Buffer.from(plain), 'text/plain', task.id);

    const before = await core.agentReadFileText(grant.ctx, { fileRef: md.file.ref });
    expect(before).toMatchObject({ extraction: 'pending', truncated: false, generation: null, text: '' });

    const run = await extractWorkspace(testDb.db, realStorage, fx.workspaceId, EXTRACTION_SPACES);
    expect(run.outcomes).toEqual(['published', 'published']);

    const readMd = await core.agentReadFileText(grant.ctx, { fileRef: md.file.ref });
    expect(readMd).toMatchObject({ extraction: 'text', truncated: false, generation: 1, text: markdown });
    expect(readMd.file).toEqual({ id: md.file.id, ref: md.file.ref, name: 'report.md', mimeType: 'text/markdown', sizeBytes: Buffer.byteLength(markdown) });
    expect(readMd.text).not.toContain('File FILE');
    const readTxt = await core.agentReadFileText(grant.ctx, { fileRef: txt.file.id });
    expect(readTxt).toMatchObject({ extraction: 'text', generation: 1, text: plain });
  }, 120_000);

  it('[core:file-text-read] the headings of a Markdown file are in the text (the header of the chunk keeps only the name), and the text has no chunk header', async () => {
    const grant = await agentOf('Titles Agent');
    const task = await newTask();
    const markdown = '# Title of the report\n\nFirst paragraph.\n\n## Subtitle of part two\n\nSecond paragraph.';
    const md = await sendFile('headings.md', Buffer.from(markdown), 'text/markdown', task.id);
    await extractWorkspace(testDb.db, realStorage, fx.workspaceId, EXTRACTION_SPACES);

    const read = await core.agentReadFileText(grant.ctx, { fileRef: md.file.ref });
    expect(read.extraction).toBe('text');
    expect(read.text).toContain('# Title of the report');
    expect(read.text).toContain('## Subtitle of part two');
    expect(read.text).toContain('First paragraph.');
    expect(read.text).toContain('Second paragraph.');
    expect(read.text).not.toContain('File FILE');
    expect(read.text).toBe(markdown);
  }, 120_000);

  it('[core:file-text-read] a PNG is unsupported, with no text, even though the file is reachable', async () => {
    const grant = await agentOf('Agent of the image');
    const task = await newTask();
    const png = await sendFile('photo.png', PNG, 'image/png', task.id);
    await extractWorkspace(testDb.db, realStorage, fx.workspaceId, EXTRACTION_SPACES);
    expect(await core.agentReadFileText(grant.ctx, { fileRef: png.file.ref })).toMatchObject({ extraction: 'unsupported', truncated: false, generation: 1, text: '' });
  });

  it('[core:file-text-read] the generation that is read is the published one: it moves after a reindexing and a chunk of a generation not published is never read', async () => {
    const grant = await agentOf('Generation Agent');
    const task = await newTask();
    const text = 'Text that changes generation without changing content.';
    const sent = await sendFile('generation.txt', Buffer.from(text), 'text/plain', task.id);
    await extractWorkspace(testDb.db, realStorage, fx.workspaceId, EXTRACTION_SPACES);
    expect((await core.agentReadFileText(grant.ctx, { fileRef: sent.file.ref })).generation).toBe(1);

    await testDb.db.insert(chunks).values({
      workspaceId: fx.workspaceId,
      itemId: sent.file.id,
      sourceRevision: 1,
      generation: 2,
      ordinal: 0,
      text: 'File FILE-x · generation.txt\n\nTEXT OF AN UNPUBLISHED GENERATION',
      embeddedTextHash: 'b'.repeat(64),
      tokenCount: 10,
      metadata: { kind: 'file', extraction: 'text' },
    });
    expect(await core.agentReadFileText(grant.ctx, { fileRef: sent.file.ref })).toMatchObject({ generation: 1, text });

    await testDb.db.delete(chunks).where(and(eq(chunks.itemId, sent.file.id), eq(chunks.generation, 2)));
    await testDb.db.update(projectionState).set({ desiredGeneration: sql`${projectionState.desiredGeneration} + 1` }).where(eq(projectionState.itemId, sent.file.id));
    await extractWorkspace(testDb.db, realStorage, fx.workspaceId, EXTRACTION_SPACES);
    expect(await core.agentReadFileText(grant.ctx, { fileRef: sent.file.ref })).toMatchObject({ extraction: 'text', generation: 2, text });
  }, 120_000);

  it('[core:file-text-read] the reach rule holds: a file outside the root of the token, in a local-only space or linked to nothing is not read (the orphan of another actor) or pending (the orphan of the agent)', async () => {
    const other = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Another list' });
    const insideTask = await newTask();
    const outsideTask = await newTask(other.list.id, 'Outside the root');
    const localSpace = (await core.createSpace(fx.ctx, { name: 'Local only' }, key())).response;
    await core.setSpaceAiPolicy(fx.ctx, localSpace.id, { aiPolicy: 'local_only' }, key());
    const localDoc = (await core.createDoc(fx.ctx, { title: 'Confidential', location: DocLocation.parse({ kind: 'space', id: localSpace.id }), contentMd: 'x' }, key())).response;
    const inside = await sendFile('inside.txt', Buffer.from('inside the root'), 'text/plain', insideTask.id);
    const outside = await sendFile('outside.txt', Buffer.from('outside the root'), 'text/plain', outsideTask.id);
    const local = await sendFile('local.txt', Buffer.from('local only'), 'text/plain', localDoc.id);
    const orphan = await sendFile('loose.txt', Buffer.from('loose file of the person'), 'text/plain');
    await extractWorkspace(testDb.db, realStorage, fx.workspaceId, EXTRACTION_SPACES);
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, root: { kind: 'list', id: fx.listId } });

    expect(await core.agentReadFileText(grant.ctx, { fileRef: inside.file.ref })).toMatchObject({ extraction: 'text', text: 'inside the root' });
    for (const hidden of [outside.file, local.file, orphan.file]) {
      expect(await domainErrorOf(core.agentReadFileText(grant.ctx, { fileRef: hidden.ref }))).toEqual({ kind: 'not_found', resource: 'file' });
    }
    const mine = await seedFile(fx.workspaceId, 'my-loose.txt', fx.agentActorId);
    expect(await core.agentReadFileText(grant.ctx, { fileRef: mine.ref })).toMatchObject({ extraction: 'pending', generation: null, text: '' });
  }, 120_000);

  it('[core:file-text-read] a text above the extraction ceiling comes cut and marked truncated, and what could not be read keeps its state', async () => {
    const grant = await agentOf('Ceiling Agent');
    const task = await newTask();
    const huge = Buffer.from(`${'repeated word of the big text '.repeat(30)}\n\n`.repeat(6000));
    const big = await sendFile('large.txt', huge, 'text/plain', task.id);
    const binary = await sendFile('data.bin', randomBytes(64), null, task.id);
    await extractWorkspace(testDb.db, realStorage, fx.workspaceId, EXTRACTION_SPACES);
    const read = await core.agentReadFileText(grant.ctx, { fileRef: big.file.ref });
    expect(read.extraction).toBe('text');
    expect(read.truncated).toBe(true);
    expect(read.text.length).toBeGreaterThan(100_000);
    expect(read.text.length).toBeLessThan(huge.length);
    expect(await core.agentReadFileText(grant.ctx, { fileRef: binary.file.ref })).toMatchObject({ extraction: 'unsupported', text: '' });
  }, 180_000);
});
