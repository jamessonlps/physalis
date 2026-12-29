import { conflict } from '@physalis/contracts';
import { attachments, chunks, embeddingSpaces, files, items, projectionState } from '@physalis/db';
import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import {
  buildDocx,
  buildPdf,
  closedPortEndpoint,
  createAttachment,
  createChatConversation,
  createCoreFixture,
  createFakeEmbeddingPort,
  createList,
  createSpace,
  deleteTask,
  archiveTask,
  FAKE_CLOUD_SPACE,
  FAKE_LOCAL_SPACE,
  docxParagraph,
  fakeVector,
  holdLock,
  insertFileRow,
  openTestDb,
  startTestS3,
  waitFor,
  waitingSessions,
  type CoreFixture,
  type FakeEmbeddingPort,
  type RunningTestS3,
  type TestDb,
} from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { AwsClient } from 'aws4fetch';
import { and, asc, eq, sql } from 'drizzle-orm';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { EXTRACT_MAX_BYTES, EXTRACT_TEXT_MAX_BYTES } from '../domain/extract-text.ts';
import type { StorageConfig } from '../../files/index.ts';
import { createCore } from '../../../create-core.ts';
import type { EmbeddingPort } from './embedding-port.ts';
import { EXTRACT_BATCH_SIZE, extractWorkspace, lateFiles, workspacesWithExtractableFiles } from './extract.ts';
import { cleanupFiles } from '../../files/index.ts';
import { indexFile } from './file-indexing.ts';
import { indexItem } from './indexing.ts';
import { syncEmbeddingSpaces } from './embedding-spaces.ts';
import type { JobLog } from '../../../queue/index.ts';
import { createObjectStorage, type ObjectStorage } from '../../files/index.ts';

const MIB = 1024 * 1024;
const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let s3: RunningTestS3;
let s3Client: AwsClient;
let core: ApiCore;
let config: StorageConfig;
let fx: CoreFixture;
const stoppers: (() => Promise<void>)[] = [];

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  [testDb, s3] = await Promise.all([openTestDb({ max: 20 }), startTestS3()]);
  s3Client = new AwsClient({ ...s3.app, service: 's3', region: s3.region, retries: 0 });
  config = { endpoint: s3.endpoint, bucket: s3.bucket, accessKeyId: s3.app.accessKeyId, secretAccessKey: s3.app.secretAccessKey, region: s3.region, retryDelaysMs: [5, 5], requestTimeoutMs: 5000 };
  core = createCore(testDb.db, { storage: config });
}, 360_000);

afterAll(async () => {
  await testDb.dispose();
  await s3.stop();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  exporter.reset();
  fx = await createCoreFixture(testDb.db, 'Extraction workspace');
});

afterEach(async () => {
  while (stoppers.length > 0) await stoppers.pop()?.();
});

const key = () => randomUUID();
const Meta = z.object({ page: z.number().optional(), truncated: z.boolean().optional() });
const metaOf = (metadata: unknown) => Meta.parse(metadata);

function spyStorage(base: ObjectStorage = createObjectStorage(config)): { readonly storage: ObjectStorage; readonly gets: string[]; readonly pulled: () => number } {
  const gets: string[] = [];
  let pulled = 0;
  const storage: ObjectStorage = {
    put: (objectKey, body, length) => base.put(objectKey, body, length),
    head: (objectKey) => base.head(objectKey),
    remove: (objectKey) => base.remove(objectKey),
    get: async (objectKey) => {
      gets.push(objectKey);
      const object = await base.get(objectKey);
      const counted = object.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            pulled += chunk.length;
            controller.enqueue(chunk);
          },
        }),
      );
      return { ...object, body: counted };
    },
  };
  return { storage, gets, pulled: () => pulled };
}

function collectingLog(): JobLog & { readonly lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const write = (level: string) => (fields: Record<string, unknown>, message: string) => {
    lines.push({ level, message, ...fields });
  };
  return { lines, info: write('info'), warn: write('warn'), error: write('error') };
}

function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.subarray(offset, offset + 65536));
      offset += 65536;
    },
  });
}

async function newTask(context: CoreFixture = fx, listId: string = context.listId, title = 'Task with attachment'): Promise<string> {
  const { response } = await core.createTask(context.ctx, { listId, title }, key());
  return response.id;
}

async function newDoc(): Promise<string> {
  const { response } = await core.createDoc(fx.ctx, { title: 'Doc with attachment', location: { kind: 'space', id: fx.spaceId }, contentMd: 'Doc text.' }, key());
  return response.id;
}

async function newChat(): Promise<string> {
  const { item } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId });
  return item.id;
}

async function sendFile(name: string, bytes: Uint8Array, contentType: string | null, ownerId?: string): Promise<string> {
  const file = await core.uploadFile(fx.ctx, { name, contentType, contentLength: bytes.length, body: streamOf(bytes) });
  if (ownerId !== undefined) await core.addAttachment(fx.ctx, ownerId, { fileId: file.id }, key());
  return file.id;
}

const utf8 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'utf8'));
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

async function chunkRows(fileId: string) {
  return testDb.db
    .select({
      ordinal: chunks.ordinal,
      generation: chunks.generation,
      sourceRevision: chunks.sourceRevision,
      spaceId: chunks.embeddingSpaceId,
      embedding: chunks.embedding,
      text: chunks.text,
      traceId: chunks.traceId,
      metadata: chunks.metadata,
    })
    .from(chunks)
    .where(and(eq(chunks.workspaceId, fx.workspaceId), eq(chunks.itemId, fileId)))
    .orderBy(asc(chunks.generation), asc(chunks.ordinal));
}

async function stateOf(fileId: string) {
  const [row] = await testDb.db.select().from(projectionState).where(and(eq(projectionState.workspaceId, fx.workspaceId), eq(projectionState.itemId, fileId)));
  return row;
}

async function refOf(fileId: string): Promise<string> {
  const [row] = await testDb.db.select({ ref: items.ref }).from(items).where(eq(items.id, fileId));
  return row?.ref ?? '';
}

async function keyOf(fileId: string): Promise<string> {
  const [row] = await testDb.db.select({ storageKey: files.storageKey }).from(files).where(eq(files.itemId, fileId));
  return row?.storageKey ?? '';
}

async function spaceIdOf(model: string): Promise<string | undefined> {
  const [row] = await testDb.db.select({ id: embeddingSpaces.id }).from(embeddingSpaces).where(and(eq(embeddingSpaces.workspaceId, fx.workspaceId), eq(embeddingSpaces.model, model)));
  return row?.id;
}

async function lexicalHits(fileId: string, word: string): Promise<number> {
  const result = await testDb.pool.query<{ total: number }>("SELECT count(*)::int AS total FROM chunks WHERE item_id = $1 AND tsv @@ plainto_tsquery('physalis_pt', $2)", [fileId, word]);
  return result.rows[0]?.total ?? 0;
}

async function setLocalOnly(spaceId: string): Promise<void> {
  await testDb.pool.query("UPDATE spaces SET ai_policy = 'local_only' WHERE id = $1", [spaceId]);
}

async function otherPlace(localOnly: boolean): Promise<{ readonly spaceId: string; readonly taskId: string }> {
  const space = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Another space', position: 'a1' });
  const { list } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: space.id });
  if (localOnly) await setLocalOnly(space.id);
  return { spaceId: space.id, taskId: await newTask(fx, list.id, 'Task of the other space') };
}

const PAGE_ONE = [
  'Contract for the provision of services between the contracting parties, signed on this date.',
  'The termination requires written prior notice with a minimum of thirty calendar days.',
  'The parties elect the court of the district of the capital to resolve any disputes arising.',
];
const PAGE_TWO = [
  'Second clause: the indemnity is limited to the amount actually paid by the contracting party.',
  'The deadline of validity is twelve months, renewable for the same period upon written agreement.',
  'None of the parties is liable for losses caused by duly proven force majeure.',
];
const PDF_TEXT = buildPdf([{ lines: PAGE_ONE }, { lines: PAGE_TWO }]);

describe('[core:extraction-file-lifecycle] the file\'s lifecycle', () => {
  it('[core:extraction-file-lifecycle] PDF, DOCX, text and Markdown linked to a task, doc and conversation become file chunks with a vector, and repeating asks nothing from S3', async () => {
    const taskId = await newTask();
    const docId = await newDoc();
    const chatId = await newChat();
    const pdf = await sendFile('contract.pdf', PDF_TEXT, 'application/pdf', taskId);
    const docx = await sendFile('proposal.docx', buildDocx([docxParagraph('Commercial proposal'), docxParagraph('Scope', { style: 'Heading1' }), docxParagraph('The schedule foresees three deliveries.')].join('')), DOCX_TYPE, docId);
    const text = await sendFile('notes.txt', utf8('Minutes of the meeting about the arbitration between the parties.'), 'text/plain');
    await createAttachment(testDb.db, { workspaceId: fx.workspaceId, ownerItemId: chatId, ownerItemType: 'chat', fileItemId: text, authorActorId: fx.actorId });
    const markdown = await sendFile('summary.md', utf8('# Summary\n\nThe warranty covers the equipment for twelve months.'), 'text/markdown', taskId);
    const port = createFakeEmbeddingPort();
    const spy = spyStorage();
    const log = collectingLog();

    const first = await extractWorkspace(testDb.db, spy.storage, fx.workspaceId, { embedding: port, log });

    expect(first.late).toBe(4);
    expect(first.outcomes).toEqual(['published', 'published', 'published', 'published']);
    expect(log.lines).toEqual([]);
    expect(spy.gets).toHaveLength(4);
    const cloudId = await spaceIdOf(FAKE_CLOUD_SPACE.model);
    expect(cloudId).toBeDefined();
    const expectations: [string, string, string, number | null][] = [
      [pdf, 'application/pdf', 'termination', 1],
      [docx, DOCX_TYPE, 'schedule', null],
      [text, 'text/plain', 'arbitration', null],
      [markdown, 'text/markdown', 'warranty', null],
    ];
    for (const [fileId, mimeType, word, page] of expectations) {
      const rows = await chunkRows(fileId);
      const ref = await refOf(fileId);
      expect(rows.length, ref).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row.metadata).toMatchObject({ kind: 'file', ref, mimeType, extraction: 'text', preparation: 2 });
        expect(row.text.startsWith(`File ${ref} · `)).toBe(true);
        expect(row.spaceId).toBe(cloudId);
        expect(row.embedding).toHaveLength(64);
        expect(row.traceId).toMatch(/^[0-9a-f]{32}$/);
        expect(row.generation).toBe(1);
      }
      const expected = fakeVector(rows[0]?.text ?? '', 64);
      expect(rows[0]?.embedding?.every((value, index) => Math.abs(value - (expected[index] ?? 99)) < 1e-6)).toBe(true);
      expect(await lexicalHits(fileId, word), word).toBeGreaterThan(0);
      if (page !== null) expect(rows.map((row) => metaOf(row.metadata).page)).toEqual([1, 2]);
      const state = await stateOf(fileId);
      expect(state?.publishedGeneration).toBe(1);
      expect(state?.inputsHash).toMatch(/^[0-9a-f]{64}$/);
      expect(state?.publishedRevision).toBe(1);
    }
    expect((await chunkRows(pdf))[0]?.text).toBe(`File ${await refOf(pdf)} · contract.pdf › Page 1\n\n${PAGE_ONE.join(' ')}`);
    expect((await chunkRows(docx)).map((row) => metaOf(row.metadata).page)).toEqual([undefined]);
    expect(port.calls.flatMap((call) => call.scope.spaceIds)).toContain(fx.spaceId);
    expect(port.calls.every((call) => call.space.model === FAKE_CLOUD_SPACE.model)).toBe(true);

    for (const fileId of [pdf, docx, text, markdown]) expect(await indexFile(testDb.db, spy.storage, fx.workspaceId, fileId, { embedding: port })).toBe('unchanged');
    const second = await extractWorkspace(testDb.db, spy.storage, fx.workspaceId, { embedding: port, log });
    expect(second).toEqual({ late: 0, outcomes: [] });
    expect(spy.gets).toHaveLength(4);
  }, 120_000);

  it('[core:extraction-file-lifecycle] with no embedding port the chunks come out with no vector and with a tsv', async () => {
    const fileId = await sendFile('notes.txt', utf8('Text about the tender of the building.'), 'text/plain', await newTask());

    const result = await extractWorkspace(testDb.db, createObjectStorage(config), fx.workspaceId, { log: collectingLog() });

    expect(result.outcomes).toEqual(['published']);
    const rows = await chunkRows(fileId);
    expect(rows.map((row) => [row.spaceId, row.embedding, row.traceId])).toEqual([[null, null, null]]);
    expect(await lexicalHits(fileId, 'tender')).toBe(1);
  }, 60_000);
});

describe('[core:extraction-only-linked-file] only the ready and linked file', () => {
  it('[core:extraction-only-linked-file] pending, deleted, ready-but-unlinked and files with all links removed are never extracted; a deleted owner does not count and an archived owner does', async () => {
    const owner = await newTask(fx, fx.listId, 'Live owner');
    const archivedOwner = await newTask(fx, fx.listId, 'Archived owner');
    const deletedOwner = await newTask(fx, fx.listId, 'Deleted owner');
    const pending = await insertFileRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, state: 'pending', title: 'pending.txt', mimeType: 'text/plain' });
    await createAttachment(testDb.db, { workspaceId: fx.workspaceId, ownerItemId: owner, fileItemId: pending.item.id, authorActorId: fx.actorId });
    const removed = await insertFileRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, state: 'deleted', title: 'deleted.txt', mimeType: 'text/plain' });
    await createAttachment(testDb.db, { workspaceId: fx.workspaceId, ownerItemId: owner, fileItemId: removed.item.id, authorActorId: fx.actorId });
    const unlinked = await sendFile('without-link.txt', utf8('nobody linked this file'), 'text/plain');
    const allRemoved = await sendFile('detached.txt', utf8('the link was removed'), 'text/plain');
    const detached = await createAttachment(testDb.db, { workspaceId: fx.workspaceId, ownerItemId: owner, fileItemId: allRemoved, authorActorId: fx.actorId });
    await testDb.db.update(attachments).set({ deletedAt: sql`now()` }).where(eq(attachments.id, detached.id));
    const ofDeleted = await sendFile('owner-deleted.txt', utf8('the owner vanished'), 'text/plain', deletedOwner);
    await deleteTask(testDb.db, deletedOwner);
    const ofArchived = await sendFile('owner-archived.txt', utf8('the owner was archived'), 'text/plain', archivedOwner);
    await archiveTask(testDb.db, archivedOwner);
    const linked = await sendFile('linked.txt', utf8('this one counts'), 'text/plain', owner);
    const spy = spyStorage();

    const result = await extractWorkspace(testDb.db, spy.storage, fx.workspaceId, { log: collectingLog() });

    expect(result.late).toBe(2);
    expect(result.outcomes).toEqual(['published', 'published']);
    expect(new Set(spy.gets)).toEqual(new Set([await keyOf(ofArchived), await keyOf(linked)]));
    for (const fileId of [pending.item.id, removed.item.id, unlinked, allRemoved, ofDeleted]) {
      expect(await chunkRows(fileId), fileId).toEqual([]);
      expect(await stateOf(fileId), fileId).toBeUndefined();
    }
    expect(await workspacesWithExtractableFiles(testDb.db)).toContain(fx.workspaceId);
    const alone = await createCoreFixture(testDb.db, 'Workspace without linked file');
    expect(await workspacesWithExtractableFiles(testDb.db)).not.toContain(alone.workspaceId);
    expect(EXTRACT_BATCH_SIZE).toBe(5);
  }, 120_000);
});

describe('[core:extraction-no-text-writes-state] a file with no text also leaves the backlog', () => {
  it('[core:extraction-no-text-writes-state] scanned PDF, a type with no extractor, a corrupted file and a file above the cap come out with a single header-only chunk, and the next round does not touch them', async () => {
    const taskId = await newTask();
    const scanned = await sendFile('scanned.pdf', buildPdf([{ image: true }]), 'application/pdf', taskId);
    const binary = await sendFile('spreadsheet quarterly.bin', randomBytes(64), null, taskId);
    const broken = await sendFile('corrupted.pdf', Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(200)]), 'application/pdf', taskId);
    const big = await insertFileRow(testDb.db, {
      workspaceId: fx.workspaceId,
      authorActorId: fx.actorId,
      state: 'available',
      title: 'huge.pdf',
      mimeType: 'application/pdf',
      sizeBytes: EXTRACT_MAX_BYTES + MIB,
      sha256: 'e'.repeat(64),
      availableAt: new Date(),
    });
    await createAttachment(testDb.db, { workspaceId: fx.workspaceId, ownerItemId: taskId, fileItemId: big.item.id, authorActorId: fx.actorId });
    const port = createFakeEmbeddingPort();
    const spy = spyStorage();

    const first = await extractWorkspace(testDb.db, spy.storage, fx.workspaceId, { embedding: port, log: collectingLog() });

    expect(first.outcomes).toEqual(['published', 'published', 'published', 'published']);
    const cases: [string, string, string][] = [
      [scanned, 'scanned.pdf', 'empty'],
      [binary, 'spreadsheet quarterly.bin', 'unsupported'],
      [broken, 'corrupted.pdf', 'failed'],
      [big.item.id, 'huge.pdf', 'too_large'],
    ];
    for (const [fileId, name, extraction] of cases) {
      const rows = await chunkRows(fileId);
      expect(rows.map((row) => row.text), name).toEqual([`File ${await refOf(fileId)} · ${name}`]);
      expect(rows[0]?.metadata).toMatchObject({ kind: 'file', extraction });
      expect(rows[0]?.embedding).toHaveLength(64);
      expect((await stateOf(fileId))?.publishedGeneration).toBe(1);
    }
    expect(await lexicalHits(binary, 'spreadsheet')).toBe(1);
    expect(spy.gets).toHaveLength(2);
    expect(spy.gets).not.toContain(await keyOf(binary));
    expect(spy.gets).not.toContain(await keyOf(big.item.id));

    const second = await extractWorkspace(testDb.db, spy.storage, fx.workspaceId, { embedding: port, log: collectingLog() });
    expect(second).toEqual({ late: 0, outcomes: [] });
    expect(spy.gets).toHaveLength(2);
  }, 120_000);
});

describe('[core:extraction-memory-cap] the file never goes into memory whole', () => {
  it('[core:extraction-memory-cap] large text is read only up to 2 MiB and the body is cancelled; the chunk is marked truncated', async () => {
    const huge = utf8(`${'repeated word of the big text '.repeat(30)}\n\n`.repeat(6000));
    expect(huge.length).toBeGreaterThan(5 * MIB);
    const fileId = await sendFile('large.txt', huge, 'text/plain', await newTask());
    const spy = spyStorage();

    const result = await extractWorkspace(testDb.db, spy.storage, fx.workspaceId, { log: collectingLog() });

    expect(result.outcomes).toEqual(['published']);
    expect(spy.gets).toHaveLength(1);
    expect(spy.pulled()).toBeGreaterThanOrEqual(EXTRACT_TEXT_MAX_BYTES);
    expect(spy.pulled()).toBeLessThan(EXTRACT_TEXT_MAX_BYTES + 2 * MIB);
    expect(spy.pulled()).toBeLessThan(huge.length);
    const rows = await chunkRows(fileId);
    expect(rows.length).toBeGreaterThan(10);
    expect(rows.every((row) => metaOf(row.metadata).truncated === true)).toBe(true);
  }, 120_000);

  it('[core:extraction-memory-cap] a size_bytes above 10 MiB does not even request the object; a size_bytes that lies is cut by the counter', async () => {
    const taskId = await newTask();
    const tooBig = await insertFileRow(testDb.db, {
      workspaceId: fx.workspaceId,
      authorActorId: fx.actorId,
      state: 'available',
      title: 'larger-than-the-cap.docx',
      mimeType: DOCX_TYPE,
      sizeBytes: EXTRACT_MAX_BYTES + 1,
      sha256: 'a'.repeat(64),
      availableAt: new Date(),
    });
    const lying = await insertFileRow(testDb.db, {
      workspaceId: fx.workspaceId,
      authorActorId: fx.actorId,
      state: 'available',
      title: 'liar.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1000,
      sha256: 'b'.repeat(64),
      availableAt: new Date(),
    });
    const response = await s3Client.fetch(`${s3.endpoint}/${s3.bucket}/${lying.file.storageKey}`, { method: 'PUT', body: Buffer.alloc(EXTRACT_MAX_BYTES + 2 * MIB) });
    await response.arrayBuffer();
    for (const file of [tooBig, lying]) await createAttachment(testDb.db, { workspaceId: fx.workspaceId, ownerItemId: taskId, fileItemId: file.item.id, authorActorId: fx.actorId });
    const spy = spyStorage();

    const result = await extractWorkspace(testDb.db, spy.storage, fx.workspaceId, { log: collectingLog() });

    expect(result.outcomes).toEqual(['published', 'published']);
    expect(spy.gets).toEqual([lying.file.storageKey]);
    expect(spy.pulled()).toBeGreaterThan(EXTRACT_MAX_BYTES);
    expect(spy.pulled()).toBeLessThan(EXTRACT_MAX_BYTES + 2 * MIB);
    expect((await chunkRows(tooBig.item.id))[0]?.metadata).toMatchObject({ extraction: 'too_large' });
    expect((await chunkRows(lying.item.id))[0]?.metadata).toMatchObject({ extraction: 'too_large' });
  }, 120_000);
});

describe('[core:extraction-local-only] the policy of the most restrictive owner', () => {
  it('[core:extraction-local-only] a file of a task in a local_only space never reaches the cloud port: it goes to the local space, or without a vector when there is no local one', async () => {
    const place = await otherPlace(true);
    const fileId = await sendFile('private.txt', utf8('Content that cannot leave the machine.'), 'text/plain', place.taskId);
    const port = createFakeEmbeddingPort();

    const result = await extractWorkspace(testDb.db, createObjectStorage(config), fx.workspaceId, { embedding: port, log: collectingLog() });

    expect(result.outcomes).toEqual(['published']);
    const rows = await chunkRows(fileId);
    expect(rows.map((row) => row.spaceId)).toEqual([await spaceIdOf(FAKE_LOCAL_SPACE.model)]);
    expect(port.calls).toHaveLength(1);
    expect(port.calls[0]?.space.model).toBe(FAKE_LOCAL_SPACE.model);
    expect(port.calls[0]?.scope.spaceIds).toEqual([place.spaceId]);

    const other = await createCoreFixture(testDb.db, 'Workspace with only cloud');
    const noLocal = createFakeEmbeddingPort({ local: null });
    const saved = fx;
    fx = other;
    const second = await newTask(other, other.listId);
    await setLocalOnly(other.spaceId);
    const again = await sendFile('without-local.txt', utf8('No space: local is not configured.'), 'text/plain', second);
    const result2 = await extractWorkspace(testDb.db, createObjectStorage(config), other.workspaceId, { embedding: noLocal, log: collectingLog() });
    expect(result2.outcomes).toEqual(['published']);
    expect(noLocal.attempts()).toBe(0);
    expect((await chunkRows(again)).map((row) => [row.spaceId, row.embedding])).toEqual([[null, null]]);
    fx = saved;
  }, 120_000);

  it('[core:extraction-local-only] linked also to a conversation, the most restrictive owner applies and the budget scope carries the spaces of all owners', async () => {
    const place = await otherPlace(true);
    const open = await otherPlace(false);
    const chatId = await newChat();
    const fileId = await sendFile('mixed.txt', utf8('File of three owners.'), 'text/plain', place.taskId);
    await createAttachment(testDb.db, { workspaceId: fx.workspaceId, ownerItemId: chatId, ownerItemType: 'chat', fileItemId: fileId, authorActorId: fx.actorId });
    await createAttachment(testDb.db, { workspaceId: fx.workspaceId, ownerItemId: open.taskId, fileItemId: fileId, authorActorId: fx.actorId });
    const port = createFakeEmbeddingPort();

    await extractWorkspace(testDb.db, createObjectStorage(config), fx.workspaceId, { embedding: port, log: collectingLog() });

    expect(port.calls.map((call) => call.space.model)).toEqual([FAKE_LOCAL_SPACE.model]);
    expect([...(port.calls[0]?.scope.spaceIds ?? [])].sort()).toEqual([place.spaceId, open.spaceId].sort());
    expect((await chunkRows(fileId)).map((row) => row.spaceId)).toEqual([await spaceIdOf(FAKE_LOCAL_SPACE.model)]);
  }, 120_000);

  it('[core:extraction-local-only] the space that becomes local_only, or a local_only owner that arrives, makes the file with a cloud vector fall behind', async () => {
    const taskId = await newTask();
    const becoming = await sendFile('becomes-local.txt', utf8('First of cloud.'), 'text/plain', taskId);
    const gaining = await sendFile('gains-owner.txt', utf8('Also starts from cloud.'), 'text/plain', await newTask());
    const port = createFakeEmbeddingPort();
    const spy = spyStorage();
    await extractWorkspace(testDb.db, spy.storage, fx.workspaceId, { embedding: port, log: collectingLog() });
    const cloudId = await spaceIdOf(FAKE_CLOUD_SPACE.model);
    const localId = await spaceIdOf(FAKE_LOCAL_SPACE.model);
    expect((await chunkRows(becoming)).map((row) => row.spaceId)).toEqual([cloudId]);
    expect((await chunkRows(gaining)).map((row) => row.spaceId)).toEqual([cloudId]);
    const synced = await syncEmbeddingSpaces(testDb.db, fx.workspaceId, port.spaces);
    expect(await lateFiles(testDb.db, fx.workspaceId, synced)).toEqual([]);

    const place = await otherPlace(false);
    const moved = await sendFile('change-of-space.txt', utf8('Third file.'), 'text/plain', place.taskId);
    await extractWorkspace(testDb.db, spy.storage, fx.workspaceId, { embedding: port, log: collectingLog() });
    await setLocalOnly(place.spaceId);
    expect(await lateFiles(testDb.db, fx.workspaceId, synced)).toEqual([moved]);
    const hidden = await otherPlace(true);
    await createAttachment(testDb.db, { workspaceId: fx.workspaceId, ownerItemId: hidden.taskId, fileItemId: gaining, authorActorId: fx.actorId });
    expect(new Set(await lateFiles(testDb.db, fx.workspaceId, synced))).toEqual(new Set([moved, gaining]));

    const before = port.calls.length;
    const result = await extractWorkspace(testDb.db, spy.storage, fx.workspaceId, { embedding: port, log: collectingLog() });

    expect(result.outcomes).toEqual(['published', 'published']);
    for (const fileId of [moved, gaining]) expect((await chunkRows(fileId)).map((row) => row.spaceId), fileId).toEqual([localId]);
    expect((await chunkRows(becoming)).map((row) => row.spaceId)).toEqual([cloudId]);
    expect(port.calls.slice(before).every((call) => call.space.model === FAKE_LOCAL_SPACE.model)).toBe(true);
    expect(await lateFiles(testDb.db, fx.workspaceId, synced)).toEqual([]);
  }, 180_000);
});

describe('[core:extraction-reindex-by-generation] reindexing by generation', () => {
  it('[core:extraction-reindex-by-generation] a new space in the configuration bumps the generation and the round redoes the chunks reusing the vector of unchanged text; changing the cloud model retires the old one and embeds again', async () => {
    const fileId = await sendFile('generation.txt', utf8(`Text stable of the file. ${'a'.repeat(250)}\n\n# Other section\n\nMore stable text to another part. ${'b'.repeat(250)}`), 'text/plain', await newTask());
    const spy = spyStorage();
    const first = createFakeEmbeddingPort();
    await extractWorkspace(testDb.db, spy.storage, fx.workspaceId, { embedding: first, log: collectingLog() });
    const before = await chunkRows(fileId);
    expect(before.map((row) => row.generation)).toEqual([1, 1]);

    const withNewLocal = createFakeEmbeddingPort({ local: { provider: 'fake_local', model: 'fake-local-embedding-2', dimension: 64 } });
    const second = await extractWorkspace(testDb.db, spy.storage, fx.workspaceId, { embedding: withNewLocal, log: collectingLog() });

    expect(second.outcomes).toEqual(['published']);
    expect(withNewLocal.attempts()).toBe(0);
    const reused = await chunkRows(fileId);
    expect(reused.map((row) => row.generation)).toEqual([2, 2]);
    expect(reused.map((row) => row.embedding)).toEqual(before.map((row) => row.embedding));
    expect((await stateOf(fileId))?.publishedGeneration).toBe(2);

    const newCloud = { provider: 'fake', model: 'fake-embedding-v2', dimension: 64 };
    const switched = createFakeEmbeddingPort({ cloud: newCloud, local: { provider: 'fake_local', model: 'fake-local-embedding-2', dimension: 64 } });
    const third = await extractWorkspace(testDb.db, spy.storage, fx.workspaceId, { embedding: switched, log: collectingLog() });

    expect(third.outcomes).toEqual(['published']);
    expect(switched.calls.flatMap((call) => call.texts)).toHaveLength(2);
    const after = await chunkRows(fileId);
    expect(after.map((row) => row.generation)).toEqual([3, 3]);
    const oldCloud = await testDb.db.select({ retiredAt: embeddingSpaces.retiredAt }).from(embeddingSpaces).where(eq(embeddingSpaces.id, before[0]?.spaceId ?? ''));
    expect(oldCloud[0]?.retiredAt).not.toBeNull();
    expect(after.map((row) => row.spaceId)).toEqual([await spaceIdOf('fake-embedding-v2'), await spaceIdOf('fake-embedding-v2')]);
    expect(spy.gets).toHaveLength(3);
    expect(await extractWorkspace(testDb.db, spy.storage, fx.workspaceId, { embedding: switched, log: collectingLog() })).toEqual({ late: 0, outcomes: [] });
  }, 120_000);
});

function withBefore(port: FakeEmbeddingPort, before: () => Promise<void>): EmbeddingPort {
  let done = false;
  return {
    spaces: port.spaces,
    embed: async (texts, space, scope) => {
      if (!done) {
        done = true;
        await before();
      }
      return port.embed(texts, space, scope);
    },
  };
}

describe('[core:extraction-discards-stale] what changed between the capture and the publication is not written', () => {
  it('[core:extraction-discards-stale] a file deleted, turned off, or with a changed hash or generation between the capture and the publication ends as discarded with no chunks written', async () => {
    const scenarios: [string, (fileId: string) => Promise<void>][] = [
      ['deleted', (fileId) => testDb.pool.query("UPDATE files SET state = 'deleted' WHERE item_id = $1", [fileId]).then(() => undefined)],
      ['detached', (fileId) => testDb.pool.query('UPDATE attachments SET deleted_at = now() WHERE file_item_id = $1', [fileId]).then(() => undefined)],
      ['hash changed', (fileId) => testDb.pool.query('UPDATE files SET sha256 = $2 WHERE item_id = $1', [fileId, 'c'.repeat(64)]).then(() => undefined)],
      [
        'generation changed',
        (fileId) =>
          testDb.pool.query("INSERT INTO projection_state (workspace_id, item_id, projection, desired_generation) VALUES ($1, $2, 'chunks', 2)", [fx.workspaceId, fileId]).then(() => undefined),
      ],
    ];
    for (const [name, change] of scenarios) {
      const fileId = await sendFile(`${name}.txt`, utf8(`Text of the scenario ${name}.`), 'text/plain', await newTask());
      const port = withBefore(createFakeEmbeddingPort(), () => change(fileId));

      expect(await indexFile(testDb.db, createObjectStorage(config), fx.workspaceId, fileId, { embedding: port }), name).toBe('discarded');

      expect(await chunkRows(fileId), name).toEqual([]);
      expect((await stateOf(fileId))?.publishedGeneration ?? null, name).toBeNull();
    }
  }, 180_000);

  it('[core:extraction-discards-stale] a file that stops existing before the capture ends as discarded', async () => {
    expect(await indexFile(testDb.db, createObjectStorage(config), fx.workspaceId, randomUUID())).toBe('discarded');
    expect(await indexItem(testDb.db, fx.workspaceId, randomUUID())).toBe('discarded');
    const unlinked = await sendFile('loose.txt', utf8('no owner'), 'text/plain');
    const spy = spyStorage();
    expect(await indexFile(testDb.db, spy.storage, fx.workspaceId, unlinked)).toBe('discarded');
    expect(spy.gets).toEqual([]);
  }, 60_000);

  it('[core:extraction-discards-stale] two jobs at the same time (holdLock) leave only one set of chunks', async () => {
    const fileId = await sendFile('concurrent.txt', utf8('Text of the file extracted by two jobs.'), 'text/plain', await newTask());
    const port = createFakeEmbeddingPort();
    const held = await holdLock(testDb.db, (tx) => tx.select({ id: items.id }).from(items).where(eq(items.id, fileId)).for('no key update'));

    const jobs = [1, 2].map(() => indexFile(testDb.db, createObjectStorage(config), fx.workspaceId, fileId, { embedding: port }));
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) >= 2, { timeoutMs: 30_000, description: 'the two jobs waiting for the file lock' });
    await held.release();
    const outcomes = await Promise.all(jobs);

    expect([...outcomes].sort()).toEqual(['published', 'unchanged']);
    expect(await chunkRows(fileId)).toHaveLength(1);
    expect((await testDb.db.select().from(projectionState).where(eq(projectionState.itemId, fileId)))).toHaveLength(1);
  }, 120_000);

  it('[core:extraction-discards-stale] a budget refusal (the daily cap) leaves the file behind, with nothing written; the provider that fails stops the round with the code', async () => {
    const fileId = await sendFile('budget.txt', utf8('Text of the budget.'), 'text/plain', await newTask());
    const refusing = createFakeEmbeddingPort({ fail: () => new DomainFailure(conflict('ai_daily_limit')) });

    const deferred = await extractWorkspace(testDb.db, createObjectStorage(config), fx.workspaceId, { embedding: refusing, log: collectingLog() });

    expect(deferred.outcomes).toEqual(['deferred']);
    expect(await chunkRows(fileId)).toEqual([]);
    const log = collectingLog();
    const broken = createFakeEmbeddingPort({ fail: () => Object.assign(new Error('secret key of the provider'), { code: 'provider_down' }) });

    const failed = await extractWorkspace(testDb.db, createObjectStorage(config), fx.workspaceId, { embedding: broken, log });

    expect(failed.outcomes).toEqual([]);
    expect(log.lines).toEqual([{ level: 'warn', message: 'file extraction stopped', job_queue: 'extract', error_code: 'provider_down' }]);
    const typed = collectingLog();
    const typeError = createFakeEmbeddingPort({ fail: () => new TypeError('detail that cannot go to the log') });
    await extractWorkspace(testDb.db, createObjectStorage(config), fx.workspaceId, { embedding: typeError, log: typed });
    expect(typed.lines).toEqual([{ level: 'warn', message: 'file extraction stopped', job_queue: 'extract', error_code: 'TypeError' }]);
    const abort = new AbortController();
    abort.abort();
    expect(await extractWorkspace(testDb.db, createObjectStorage(config), fx.workspaceId, { embedding: createFakeEmbeddingPort(), log: collectingLog(), signal: abort.signal })).toEqual({ late: 1, outcomes: [] });
    expect(await chunkRows(fileId)).toEqual([]);
  }, 120_000);

  it('[core:extraction-discards-stale] a space that becomes local_only between the reservation and the publication redoes the choice without extracting again; if it persists, the round stops', async () => {
    const taskId = await newTask();
    const fileId = await sendFile('changes-in-the-middle.txt', utf8('Text of the policy that changes.'), 'text/plain', taskId);
    let calls = 0;
    const refusing: EmbeddingPort = {
      spaces: createFakeEmbeddingPort().spaces,
      embed: async (texts, space) => {
        calls += 1;
        if (calls === 1) {
          await setLocalOnly(fx.spaceId);
          throw new DomainFailure(conflict('ai_policy_local_only'));
        }
        return texts.map((text) => fakeVector(text, space.dimension));
      },
    };
    const spy = spyStorage();

    expect(await indexFile(testDb.db, spy.storage, fx.workspaceId, fileId, { embedding: refusing })).toBe('published');

    expect(spy.gets).toHaveLength(1);
    expect(calls).toBe(2);
    expect((await chunkRows(fileId)).map((row) => row.spaceId)).toEqual([await spaceIdOf(FAKE_LOCAL_SPACE.model)]);
    const stubborn: EmbeddingPort = {
      spaces: createFakeEmbeddingPort().spaces,
      embed: () => Promise.reject(new DomainFailure(conflict('ai_policy_local_only'))),
    };
    const other = await sendFile('stubborn.txt', utf8('Text that never passes.'), 'text/plain', taskId);
    await expect(indexFile(testDb.db, spy.storage, fx.workspaceId, other, { embedding: stubborn })).rejects.toBeInstanceOf(DomainFailure);
    expect(await chunkRows(other)).toEqual([]);
  }, 120_000);
});

async function startFailingS3(): Promise<string> {
  const sockets = new Set<Socket>();
  const server = createServer((request, response) => {
    request.resume();
    response.writeHead(500).end();
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  stoppers.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the server did not open a TCP port');
  return `http://127.0.0.1:${String(address.port)}`;
}

describe('[core:extraction-storage-down] storage is down', () => {
  it('[core:extraction-storage-down] S3 down or erroring: the round stops with a warn carrying only the code, nothing is written or marked failed, and the next round publishes', async () => {
    const fileId = await sendFile('waits.pdf', PDF_TEXT, 'application/pdf', await newTask());
    const port = createFakeEmbeddingPort();
    const endpoints = [await closedPortEndpoint(), await startFailingS3()];
    for (const endpoint of endpoints) {
      const log = collectingLog();
      const down = createObjectStorage({ ...config, endpoint, log: collectingLog() });

      const result = await extractWorkspace(testDb.db, down, fx.workspaceId, { embedding: port, log });

      expect(result).toEqual({ late: 1, outcomes: [] });
      expect(log.lines).toEqual([{ level: 'warn', message: 'file extraction stopped', job_queue: 'extract', error_code: 'unavailable' }]);
      expect(await chunkRows(fileId)).toEqual([]);
      expect(await stateOf(fileId)).toBeUndefined();
    }
    const back = await extractWorkspace(testDb.db, createObjectStorage(config), fx.workspaceId, { embedding: port, log: collectingLog() });
    expect(back.outcomes).toEqual(['published']);
    expect((await chunkRows(fileId))[0]?.metadata).toMatchObject({ extraction: 'text' });
  }, 120_000);
});

describe('[core:extraction-no-content-in-log] name and text never go to a log, span or error', () => {
  it('[core:extraction-no-content-in-log] on success and on failure, nothing of the name or of the extracted text appears in a log, span attribute or error message', async () => {
    const taskId = await newTask();
    const good = await sendFile('secret-confidential-alpha.pdf', buildPdf([{ lines: ['The secret word is zeta-puzzle.'] }]), 'application/pdf', taskId);
    const broken = await sendFile('broken-secret-beta.pdf', Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('content-secret-gamma')]), 'application/pdf', taskId);
    const plain = await sendFile('text-reserved-delta.txt', utf8('reserved-phrase-epsilon in text'), 'text/plain', taskId);
    const log = collectingLog();
    const port = createFakeEmbeddingPort();
    const errors: string[] = [];

    await extractWorkspace(testDb.db, createObjectStorage(config), fx.workspaceId, { embedding: port, log });
    const down = createObjectStorage({ ...config, endpoint: await closedPortEndpoint(), log: collectingLog() });
    await testDb.pool.query('DELETE FROM chunks WHERE item_id = ANY($1)', [[good, broken, plain]]);
    await testDb.pool.query('DELETE FROM projection_state WHERE item_id = ANY($1)', [[good, broken, plain]]);
    await extractWorkspace(testDb.db, down, fx.workspaceId, { embedding: port, log });
    try {
      await indexFile(testDb.db, down, fx.workspaceId, good, { embedding: port });
    } catch (error) {
      errors.push(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }

    expect(errors).toEqual(['StorageFailure: file storage: unavailable']);
    const spans = exporter.getFinishedSpans();
    expect(spans.map((span) => span.name)).toEqual(expect.arrayContaining(['extract.run', 'extract.file']));
    const everything = JSON.stringify({ log: log.lines, errors, spans: spans.map((span) => ({ name: span.name, attributes: span.attributes, events: span.events, status: span.status })) });
    for (const secret of ['secret', 'confidential', 'alfa', 'broken', 'confidential', 'beta', 'gama', 'reservad', 'delta', 'epsilon', 'zeta', 'puzzle', '.pdf', '.txt']) {
      expect(everything, secret).not.toContain(secret);
    }
    for (const span of spans.filter((candidate) => candidate.name.startsWith('extract.'))) {
      for (const attribute of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(attribute), attribute).toBe(true);
    }
    const fileSpan = spans.find((span) => span.name === 'extract.file' && span.attributes['extract.outcome'] === 'text');
    expect(fileSpan?.attributes).toMatchObject({ 'extract.page_count': 1, 'extract.chunk_count': 1, 'index.outcome': 'published', 'file.mime_type': 'application/pdf' });
    const run = spans.find((span) => span.name === 'extract.run');
    expect(run?.attributes['extract.file_count']).toBe(3);
  }, 120_000);
});

describe('[core:extraction-cleanup-deletes-chunks] cleanup of an extracted file', () => {
  it('[core:extraction-cleanup-deletes-chunks] deletes chunks, projection_state, unlinked links, the files row and the item in one transaction, with no foreign key error, and repeating changes nothing', async () => {
    const taskId = await newTask();
    const fileId = await sendFile('to-clean.txt', utf8('Text that will be cleaned together with the file.'), 'text/plain', taskId);
    const keep = await sendFile('stays.txt', utf8('This file stays linked.'), 'text/plain', taskId);
    const spy = spyStorage();
    await extractWorkspace(testDb.db, spy.storage, fx.workspaceId, { embedding: createFakeEmbeddingPort(), log: collectingLog() });
    expect(await chunkRows(fileId)).not.toHaveLength(0);
    const attachment = (await testDb.pool.query<{ id: string }>('SELECT id FROM attachments WHERE file_item_id = $1', [fileId])).rows[0];
    await core.removeAttachment(fx.ctx, taskId, attachment?.id ?? '', key());
    const storageKey = await keyOf(fileId);

    const result = await cleanupFiles(testDb.db, spy.storage, fx.workspaceId, new Date(Date.now() + 7 * 3_600_000));

    expect(result).toEqual({ removed: 1, failed: 0 });
    const remaining = async (table: string, column = 'item_id') => (await testDb.pool.query<{ total: number }>(`SELECT count(*)::int AS total FROM ${table} WHERE ${column} = $1`, [fileId])).rows[0]?.total;
    expect([await remaining('chunks'), await remaining('projection_state'), await remaining('attachments', 'file_item_id'), await remaining('files'), await remaining('items', 'id')]).toEqual([0, 0, 0, 0, 0]);
    expect(await spy.storage.head(storageKey)).toBeNull();
    expect(await chunkRows(keep)).not.toHaveLength(0);
    expect(await cleanupFiles(testDb.db, spy.storage, fx.workspaceId, new Date(Date.now() + 7 * 3_600_000))).toEqual({ removed: 0, failed: 0 });
    expect(await chunkRows(keep)).not.toHaveLength(0);
  }, 120_000);
});
