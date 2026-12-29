import { BeginDownloadToolOutput, DocLocation, GetSessionToolOutput, ReadAttachmentToolOutput } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import {
  createAgentActor,
  createCoreFixture,
  createList,
  createTaskViaCore,
  endSession,
  grantAgentSession,
  openTestDb,
  runFileExtraction,
  startTestS3,
  type AgentGrant,
  type CoreFixture,
  type RunningTestS3,
  type TestDb,
} from '@physalis/testing';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { connectClient, errorOf, recordingJobQueue, startApi, structured, type McpClient, type RunningApi } from '../../../../test-kit/mcp-kit.ts';

const clock = movableClock(new Date('2026-12-09T12:00:00.000Z'));
const key = () => `reading-attachments-${randomUUID()}`;
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const PAGE_TOKEN_LIMIT = 1000;

let testDb: TestDb;
let s3: RunningTestS3;
let storageConfig: Parameters<typeof runFileExtraction>[1];
let coreWithS3: ApiCore;
let api: RunningApi;
let apiNoS3: RunningApi;
let fx: CoreFixture;
let otherListId: string;

beforeAll(async () => {
  [testDb, s3] = await Promise.all([openTestDb({ max: 20 }), startTestS3()]);
  storageConfig = { endpoint: s3.endpoint, bucket: s3.bucket, accessKeyId: s3.app.accessKeyId, secretAccessKey: s3.app.secretAccessKey, region: s3.region, retryDelaysMs: [100, 300] };
  coreWithS3 = createCore(testDb.db, { jobQueue: recordingJobQueue(), storage: storageConfig });
  api = await startApi(coreWithS3, clock, { responseTokenLimit: PAGE_TOKEN_LIMIT });
  apiNoS3 = await startApi(createCore(testDb.db, { jobQueue: recordingJobQueue() }), clock);
  fx = await createCoreFixture(testDb.db, 'Workspace of the readings of attachments via MCP');
  otherListId = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Outside the root' })).list.id;
}, 360_000);

afterAll(async () => {
  await apiNoS3.close();
  await api.close();
  await s3.stop();
  await testDb.dispose();
});

function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function newAgent(name: string, options: { endSession?: boolean } = {}): Promise<AgentGrant> {
  const agent = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name });
  const grant = await grantAgentSession(testDb.db, {
    ctx: fx.ctx,
    agentActorId: agent.id,
    now: clock.now(),
    root: { kind: 'list', id: fx.listId },
  });
  if (options.endSession === true) await endSession(coreWithS3, fx.ctx, grant.sessionId, clock.now());
  return grant;
}

async function withMcp<T>(grant: AgentGrant, fn: (mcp: McpClient) => Promise<T>, url: string = api.mcpUrl): Promise<T> {
  const mcp = await connectClient(url, grant.token);
  try {
    return await fn(mcp);
  } finally {
    await mcp.close();
  }
}

async function attached(name: string, bytes: Uint8Array, contentType: string | null, ownerId: string) {
  const file = await coreWithS3.uploadFile(fx.ctx, { name, contentType, contentLength: bytes.length, body: streamOf(bytes) });
  const attachment = (await coreWithS3.addAttachment(fx.ctx, ownerId, { fileId: file.id }, key())).response;
  return { file, attachmentId: attachment.id };
}

function rawRequest(port: number, method: string, path: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (part: Buffer) => parts.push(part));
      res.on('end', () => {
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts) });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function ticketCount(tokenId: string): Promise<number> {
  const result = await testDb.pool.query<{ total: number }>('SELECT count(*)::int AS total FROM mcp_download_tickets WHERE token_id = $1', [tokenId]);
  return result.rows[0]?.total ?? -1;
}

const PDF_BYTES = Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(2048)]);

describe('[api:mcp-download-http] begin_download + GET /mcp/downloads/:ticket over HTTP', () => {
  it('[api:mcp-download-http] the URL downloads the same bytes with the headers of the contract, once: the second GET is 401', async () => {
    const task = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Task of the download' });
    const { file } = await attached('résumé "final".pdf', PDF_BYTES, 'application/pdf', task.id);
    const grant = await newAgent('Agent of the download');

    await withMcp(grant, async (mcp) => {
      const begun = structured(await mcp.call('begin_download', { fileRef: file.ref }), BeginDownloadToolOutput);
      expect(begun.method).toBe('GET');
      expect(begun.downloadUrl).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${String(api.port)}/mcp/downloads/[A-Za-z0-9_-]{43}$`));
      expect(begun.file).toMatchObject({ id: file.id, ref: file.ref, name: 'résumé "final".pdf', mimeType: 'application/pdf', sizeBytes: PDF_BYTES.length });
      expect(begun.expiresAt).toBe(new Date(clock.now().getTime() + 300_000).toISOString());

      const response = await fetch(begun.downloadUrl);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('application/pdf');
      expect(response.headers.get('content-length')).toBe(String(PDF_BYTES.length));
      expect(response.headers.get('content-disposition')).toBe(`attachment; filename="r_sum_ _final_.pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9%20%22final%22.pdf`);
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(sha(Buffer.from(await response.arrayBuffer()))).toBe(sha(PDF_BYTES));

      const again = await fetch(begun.downloadUrl);
      expect(again.status).toBe(401);
      expect(z.object({ error: z.object({ code: z.string(), message: z.string(), traceId: z.string() }) }).parse(await again.json()).error).toMatchObject({
        code: 'unauthenticated',
        message: 'Invalid, used or expired download URL. Call begin_download again.',
      });
      expect(await ticketCount(grant.tokenId)).toBe(0);
      const ticket = new URL(begun.downloadUrl).pathname.split('/').at(-1) ?? '';
      expect(ticket).toHaveLength(43);
      expect(api.logs.text()).not.toContain(ticket);
      expect(api.logs.parsed().map((line) => z.object({ path: z.string().optional() }).parse(line).path)).toContain('/mcp/downloads/{ticket}');
    });
  });

  it('[api:mcp-download-http] a HEAD is 405 and does not spend the URL, the GET still works after it; POST is 405 too, with Allow: GET', async () => {
    const task = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Task of the HEAD' });
    const bytes = randomBytes(1024);
    const { file } = await attached('head.bin', bytes, 'application/octet-stream', task.id);
    const grant = await newAgent('Agent of the HEAD');

    await withMcp(grant, async (mcp) => {
      const begun = structured(await mcp.call('begin_download', { fileRef: file.id }), BeginDownloadToolOutput);
      const path = new URL(begun.downloadUrl).pathname;
      const head = await rawRequest(api.port, 'HEAD', path);
      expect(head.status).toBe(405);
      expect(head.headers['allow']).toBe('GET');
      expect(head.body).toHaveLength(0);
      const post = await rawRequest(api.port, 'POST', path);
      expect(post.status).toBe(405);
      expect(post.headers['allow']).toBe('GET');
      expect(await ticketCount(grant.tokenId)).toBe(1);
      const response = await fetch(begun.downloadUrl);
      expect(response.status).toBe(200);
      expect(sha(Buffer.from(await response.arrayBuffer()))).toBe(sha(bytes));
    });
  });

  it('[api:mcp-download-http] an Origin the server does not allow is 403, and it does not spend the URL either', async () => {
    const task = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Task of the source' });
    const { file } = await attached('source.txt', Buffer.from('source'), 'text/plain', task.id);
    const grant = await newAgent('Agent of the source');
    await withMcp(grant, async (mcp) => {
      const begun = structured(await mcp.call('begin_download', { fileRef: file.ref }), BeginDownloadToolOutput);
      const path = new URL(begun.downloadUrl).pathname;
      for (const origin of ['https://evil.example', 'http://localhost:5173', 'null']) {
        expect((await rawRequest(api.port, 'GET', path, { Origin: origin })).status).toBe(403);
      }
      expect((await fetch(begun.downloadUrl)).status).toBe(200);
    });
  });

  it('[api:mcp-download-http] the token revoked between the emission and the GET is 401; the link turned off by the person is 404; the deadline passed is 401', async () => {
    const task = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Task of the rechecks' });
    const revoked = await attached('revoked.txt', Buffer.from('revoked'), 'text/plain', task.id);
    const detached = await attached('detached.txt', Buffer.from('detached'), 'text/plain', task.id);
    const late = await attached('late.txt', Buffer.from('late'), 'text/plain', task.id);
    const grant = await newAgent('Agent of the rechecks');

    await withMcp(grant, async (mcp) => {
      const urlOf = async (fileRef: string) => structured(await mcp.call('begin_download', { fileRef }), BeginDownloadToolOutput).downloadUrl;
      const revokedUrl = await urlOf(revoked.file.ref);
      const detachedUrl = await urlOf(detached.file.ref);
      const lateUrl = await urlOf(late.file.ref);

      await coreWithS3.removeAttachment(fx.ctx, task.id, detached.attachmentId, key());
      const gone = await fetch(detachedUrl);
      expect(gone.status).toBe(404);
      expect(z.object({ error: z.object({ code: z.string(), details: z.object({ resource: z.string() }) }) }).parse(await gone.json()).error).toMatchObject({ code: 'not_found', details: { resource: 'file' } });

      const before = clock.now();
      clock.set(new Date(before.getTime() + 301_000));
      try {
        expect((await fetch(lateUrl)).status).toBe(401);
      } finally {
        clock.set(before);
      }
      await coreWithS3.revokeConnection(fx.ctx, grant.tokenId, key(), clock.now());
      expect((await fetch(revokedUrl)).status).toBe(401);
    });
  });

  it('[api:mcp-download-http] it needs no scope and opens no work period: with the period closed, and with an open one that stays the same', async () => {
    const task = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Task without session' });
    const bytes = randomBytes(512);
    const { file } = await attached('without-session.bin', bytes, 'application/octet-stream', task.id);
    const ended = await newAgent('Agent without session', { endSession: true });
    await withMcp(ended, async (mcp) => {
      const begun = structured(await mcp.call('begin_download', { fileRef: file.ref }), BeginDownloadToolOutput);
      expect(sha(Buffer.from(await (await fetch(begun.downloadUrl)).arrayBuffer()))).toBe(sha(bytes));
    });

    const active = await newAgent('Agent with session');
    await withMcp(active, async (mcp) => {
      const sessionBefore = structured(await mcp.call('get_session', {}), GetSessionToolOutput);
      const begun = structured(await mcp.call('begin_download', { fileRef: file.ref }), BeginDownloadToolOutput);
      expect((await fetch(begun.downloadUrl)).status).toBe(200);
      const sessionAfter = structured(await mcp.call('get_session', {}), GetSessionToolOutput);
      expect(sessionAfter.period).not.toBeNull();
      expect(sessionAfter.period).toEqual(sessionBefore.period);
    });
  });

  it('[api:mcp-download-http] outside the root and in a local-only space the file does not exist for begin_download; with the storage off it is storage_unavailable', async () => {
    const outsideTask = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: otherListId, title: 'Outside the root' });
    const outside = await attached('outside.txt', Buffer.from('outside'), 'text/plain', outsideTask.id);
    const insideTask = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Inside the root' });
    const inside = await attached('inside.txt', Buffer.from('inside'), 'text/plain', insideTask.id);
    const localSpace = (await coreWithS3.createSpace(fx.ctx, { name: 'Local only' }, key())).response;
    await coreWithS3.setSpaceAiPolicy(fx.ctx, localSpace.id, { aiPolicy: 'local_only' }, key());
    const localDoc = (await coreWithS3.createDoc(fx.ctx, { title: 'Confidential doc', location: DocLocation.parse({ kind: 'space', id: localSpace.id }), contentMd: 'x' }, key())).response;
    const local = await attached('confidential.txt', Buffer.from('confidential'), 'text/plain', localDoc.id);
    const grant = await newAgent('Agent of the reach');

    await withMcp(grant, async (mcp) => {
      for (const hidden of [outside.file, local.file]) {
        for (const fileRef of [hidden.ref, hidden.id]) {
          expect(errorOf(await mcp.call('begin_download', { fileRef }))).toMatchObject({ code: 'not_found', details: { resource: 'file' } });
        }
      }
    });
    await withMcp(grant, async (mcp) => {
      expect(errorOf(await mcp.call('begin_download', { fileRef: inside.file.ref })).code).toBe('storage_unavailable');
    }, apiNoS3.mcpUrl);
  });
});

describe('[api:mcp-read-attachment-http] read_attachment over HTTP', () => {
  it('[api:mcp-read-attachment-http] a text bigger than the response limit is read whole following nextCursor, and the pages joined are the extracted text', async () => {
    const task = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Task with long text' });
    const text = Array.from({ length: 220 }, (_, index) => `Paragraph ${String(index)}: text of the report with accents, café and façade.`).join('\n\n');
    const { file } = await attached('long.md', Buffer.from(text), 'text/markdown', task.id);
    const grant = await newAgent('Reader Agent');

    await withMcp(grant, async (mcp) => {
      const pending = structured(await mcp.call('read_attachment', { fileRef: file.ref }), ReadAttachmentToolOutput);
      expect(pending).toMatchObject({ extraction: 'pending', text: '', offset: 0, totalLength: 0, nextCursor: null, file: { id: file.id, ref: file.ref } });

      expect(await runFileExtraction(testDb.db, storageConfig, fx.workspaceId)).toContain('published');

      const pages: ReadAttachmentToolOutput[] = [];
      let cursor: string | undefined;
      do {
        const reply = await mcp.call('read_attachment', { fileRef: file.id, ...(cursor === undefined ? {} : { cursor }) });
        const page = structured(reply, ReadAttachmentToolOutput);
        expect(JSON.stringify(reply.structuredContent).length / 4).toBeLessThanOrEqual(PAGE_TOKEN_LIMIT);
        pages.push(page);
        cursor = page.nextCursor ?? undefined;
        expect(pages.length).toBeLessThan(200);
      } while (cursor !== undefined);

      expect(pages.length).toBeGreaterThan(3);
      expect(pages.map((page) => page.text).join('')).toBe(text);
      expect(pages.every((page) => page.extraction === 'text' && page.totalLength === Array.from(text).length && !page.truncated)).toBe(true);
      expect(pages.map((page) => page.offset)).toEqual(pages.map((_, index) => pages.slice(0, index).reduce((sum, page) => sum + Array.from(page.text).length, 0)));
      expect(pages.at(-1)?.nextCursor).toBeNull();
      const other = await attached('other.md', Buffer.from('other text'), 'text/markdown', task.id);
      await runFileExtraction(testDb.db, storageConfig, fx.workspaceId);
      const first = structured(await mcp.call('read_attachment', { fileRef: file.ref }), ReadAttachmentToolOutput);
      const foreign = errorOf(await mcp.call('read_attachment', { fileRef: other.file.ref, cursor: first.nextCursor ?? '' }));
      expect(foreign).toMatchObject({ code: 'validation', details: { issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] } });
    });
  }, 180_000);

  it('[api:mcp-read-attachment-http] a PNG answers with its metadata and unsupported, with no text', async () => {
    const task = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Task with image' });
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]), randomBytes(64)]);
    const { file } = await attached('photo.png', png, 'image/png', task.id);
    await runFileExtraction(testDb.db, storageConfig, fx.workspaceId);
    const grant = await newAgent('Agent of the image');
    await withMcp(grant, async (mcp) => {
      const read = structured(await mcp.call('read_attachment', { fileRef: file.ref }), ReadAttachmentToolOutput);
      expect(read).toMatchObject({
        extraction: 'unsupported',
        truncated: false,
        text: '',
        offset: 0,
        totalLength: 0,
        nextCursor: null,
        file: { id: file.id, ref: file.ref, name: 'photo.png', mimeType: 'image/png', sizeBytes: png.length },
      });
    });
  });

  it('[api:mcp-read-attachment-http] outside the root and in a local-only space the file is not_found of a file, by ref and by id; it works with no session and spends no quota', async () => {
    const outsideTask = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: otherListId, title: 'Outside the root of the reading' });
    const outside = await attached('outside-reading.txt', Buffer.from('outside the root'), 'text/plain', outsideTask.id);
    const insideTask = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Inside the root of the reading' });
    const inside = await attached('inside-reading.txt', Buffer.from('inside the root'), 'text/plain', insideTask.id);
    const localSpace = (await coreWithS3.createSpace(fx.ctx, { name: 'Local only space of the reading' }, key())).response;
    await coreWithS3.setSpaceAiPolicy(fx.ctx, localSpace.id, { aiPolicy: 'local_only' }, key());
    const localDoc = (await coreWithS3.createDoc(fx.ctx, { title: 'Confidential doc of the reading', location: DocLocation.parse({ kind: 'space', id: localSpace.id }), contentMd: 'x' }, key())).response;
    const local = await attached('confidential-reading.txt', Buffer.from('confidential'), 'text/plain', localDoc.id);
    await runFileExtraction(testDb.db, storageConfig, fx.workspaceId);

    const ended = await newAgent('Reader Agent without session', { endSession: true });
    await withMcp(ended, async (mcp) => {
      expect(structured(await mcp.call('read_attachment', { fileRef: inside.file.ref }), ReadAttachmentToolOutput)).toMatchObject({ extraction: 'text', text: 'inside the root' });
      for (const hidden of [outside.file, local.file]) {
        for (const fileRef of [hidden.ref, hidden.id]) {
          expect(errorOf(await mcp.call('read_attachment', { fileRef }))).toMatchObject({ code: 'not_found', details: { resource: 'file' } });
        }
      }
      expect(errorOf(await mcp.call('read_attachment', { fileRef: 'FILE-999999' }))).toMatchObject({ code: 'not_found', details: { resource: 'file' } });
    });

    const active = await newAgent('Reader Agent with session');
    await withMcp(active, async (mcp) => {
      const before = structured(await mcp.call('get_session', {}), GetSessionToolOutput);
      structured(await mcp.call('read_attachment', { fileRef: inside.file.ref }), ReadAttachmentToolOutput);
      expect(structured(await mcp.call('get_session', {}), GetSessionToolOutput).period).toEqual(before.period);
    });
  });
});
