import {
  ATTACHMENT_MAX_BYTES,
  AttachFileToolOutput,
  BeginUploadToolOutput,
  DetachFileToolOutput,
  GetItemDocResult,
  GetItemToolOutput,
  UploadAttachmentToolOutput,
  UserId,
  WorkspaceId,
} from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import {
  createAgentActor,
  createList,
  createTaskViaCore,
  grantAgentSession,
  openTestDb,
  seedSynthetic,
  startTestS3,
  TEST_USER_PASSWORD,
  type AgentGrant,
  type RunningTestS3,
  type TestDb,
} from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loginOverHttp } from '../../../../test-kit/contract-kit.ts';
import { memoryLogger, movableClock, ORIGIN, TEST_AI } from '../../../../test-kit/fake-core.ts';
import { connectClient, errorOf, recordingJobQueue, startApi, structured, jsonOf, type McpClient, type RunningApi } from '../../../../test-kit/mcp-kit.ts';
import { createApp } from '../../../app.ts';

const clock = movableClock(new Date('2026-11-26T12:00:00.000Z'));
const key = () => `attachments-mcp-${randomUUID()}`;

let testDb: TestDb;
let s3: RunningTestS3;
let coreWithS3: ApiCore;
let coreNoS3: ApiCore;
let api: RunningApi;
let apiNoS3: RunningApi;
let workspaceId: string;
let actorId: string;
let spaceId: string;
let listId: string;
let otherListId: string;
let grant: AgentGrant;
let userBearerToken: string;
let appHttpUrl: string;

beforeAll(async () => {
  [testDb, s3] = await Promise.all([openTestDb({ max: 20 }), startTestS3()]);
  const storage = {
    endpoint: s3.endpoint,
    bucket: s3.bucket,
    accessKeyId: s3.app.accessKeyId,
    secretAccessKey: s3.app.secretAccessKey,
    region: s3.region,
    retryDelaysMs: [100, 300],
  };
  coreWithS3 = createCore(testDb.db, { jobQueue: recordingJobQueue(), storage });
  coreNoS3 = createCore(testDb.db, { jobQueue: recordingJobQueue() });
  api = await startApi(coreWithS3, clock);
  apiNoS3 = await startApi(coreNoS3, clock);

  const [seedWorkspace] = (await seedSynthetic(testDb)).workspaces;
  workspaceId = seedWorkspace.id;

  const loginApp = createApp({
    core: coreWithS3,
    ai: TEST_AI,
    clock,
    config: { allowedOrigins: [ORIGIN], secureCookies: false, validateResponses: false, mcp: { rateLimitPerMinute: 120, responseTokenLimit: 8000, allowedOrigins: [] }, google: null },
    logger: memoryLogger().logger,
  });
  userBearerToken = await loginOverHttp(loginApp, 'dev@physalis.local', TEST_USER_PASSWORD);
  const user = await coreWithS3.authenticate(userBearerToken, clock.now());
  if (user === null) throw new Error('user session should open');
  const resolvedActor = await coreWithS3.resolveActor(UserId.parse(user.id), WorkspaceId.parse(workspaceId));
  if (resolvedActor === null) throw new Error('user should be a member');
  actorId = resolvedActor;

  const hierarchy = await coreWithS3.getHierarchy({ workspaceId, actorId });
  const firstSpace = hierarchy.spaces[0];
  const firstList = firstSpace?.lists[0] ?? firstSpace?.folders[0]?.lists[0];
  if (firstSpace === undefined || firstList === undefined) throw new Error('expected space and list');
  spaceId = firstSpace.id;
  listId = firstList.id;
  otherListId = (await createList(testDb.db, { workspaceId, spaceId, name: 'Outside the root of the attachments' })).list.id;

  const agent = await createAgentActor(testDb.db, { workspaceId, name: 'Agent attachments MCP' });
  grant = await grantAgentSession(testDb.db, {
    ctx: { workspaceId, actorId },
    agentActorId: agent.id,
    now: clock.now(),
    root: { kind: 'list', id: listId },
  });
  appHttpUrl = `http://127.0.0.1:${String(api.port)}`;
}, 360_000);

afterAll(async () => {
  await apiNoS3.close();
  await api.close();
  await s3.stop();
  await testDb.dispose();
});

async function withMcp<T>(mcpUrl: string, token: string, fn: (mcp: McpClient) => Promise<T>): Promise<T> {
  const mcp = await connectClient(mcpUrl, token);
  try {
    return await fn(mcp);
  } finally {
    await mcp.close();
  }
}

describe('[mcp:attachments] MCP tools and begin_upload + POST /mcp/uploads/:ticket stream uploads', () => {
  it('[mcp:attachments] uploads via tool (UTF-8 & Base64), shares with attach_file, shows in get_item on tasks & docs, and detaches keeping file available', async () => {
    const task = await createTaskViaCore(testDb.db, { workspaceId, actorId, listId, title: 'Task with attachments MCP' });
    const doc = (await coreWithS3.createDoc({ workspaceId, actorId }, { title: 'Doc with attachments MCP', location: { kind: 'list', id: listId }, contentMd: 'Doc body.' }, key())).response;
    const textPayload = 'Résumé in UTF-8\nLine 2\n';
    const pdfPayload = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from('content pdf')]);

    await withMcp(api.mcpUrl, grant.token, async (mcp) => {
      const uploadedText = structured(
        await mcp.call('upload_attachment', { ref: task.ref, name: 'report.md', contentText: textPayload, idempotencyKey: key() }),
        UploadAttachmentToolOutput,
      );
      expect(uploadedText.ownerRef).toBe(task.ref);
      expect(uploadedText.attachment.file.name).toBe('report.md');

      const uploadedPdf = structured(
        await mcp.call('upload_attachment', { ref: doc.ref, name: 'espec.pdf', contentBase64: pdfPayload.toString('base64'), idempotencyKey: key() }),
        UploadAttachmentToolOutput,
      );
      expect(uploadedPdf.ownerRef).toBe(doc.ref);
      expect(uploadedPdf.attachment.file.mimeType).toBe('application/pdf');

      const sharedToDoc = structured(
        await mcp.call('attach_file', { ref: doc.ref, fileRef: uploadedText.attachment.file.ref, idempotencyKey: key() }),
        AttachFileToolOutput,
      );
      expect(sharedToDoc.attachment.file.id).toBe(uploadedText.attachment.file.id);

      const taskItemReply = await mcp.call('get_item', { ref: task.ref });
      const taskItem = structured(taskItemReply, GetItemToolOutput);
      expect(taskItem.attachments.map((att) => [att.file.ref, att.file.name])).toEqual([[uploadedText.attachment.file.ref, 'report.md']]);
      expect(jsonOf(taskItemReply)).toContain('"name":"report.md"');

      const docItemReply = await mcp.call('get_item', { ref: doc.ref });
      const docItem = GetItemDocResult.parse(docItemReply.structuredContent).doc;
      expect(docItem.attachments.map((att) => att.file.ref)).toEqual([uploadedPdf.attachment.file.ref, uploadedText.attachment.file.ref]);
      expect(jsonOf(docItemReply)).toContain('"name":"espec.pdf"');

      const download = await fetch(`${appHttpUrl}/workspaces/${workspaceId}/files/${uploadedPdf.attachment.file.id}/content`, {
        headers: { Authorization: `Bearer ${userBearerToken}` },
      });
      expect(download.status).toBe(200);
      expect(Buffer.from(await download.arrayBuffer())).toEqual(pdfPayload);

      structured(
        await mcp.call('detach_file', { ref: task.ref, attachmentId: uploadedText.attachment.id, idempotencyKey: key() }),
        DetachFileToolOutput,
      );
      const retainedOpen = await fetch(`${appHttpUrl}/workspaces/${workspaceId}/files/${uploadedText.attachment.file.id}/content`, {
        headers: { Authorization: `Bearer ${userBearerToken}` },
      });
      expect(retainedOpen.status).toBe(200);
      await retainedOpen.body?.cancel();
    });
  });

  it('[mcp:attachments] handles begin_upload + POST /mcp/uploads/:ticket stream uploads without Bearer and HTTP status codes (201, 405, 413, 401, 403, 404, 503)', async () => {
    const taskInside = await createTaskViaCore(testDb.db, { workspaceId, actorId, listId, title: 'Target stream' });
    const taskOutside = await createTaskViaCore(testDb.db, { workspaceId, actorId, listId: otherListId, title: 'Outside stream' });
    const bytes = Buffer.from('content sent by HTTP stream');

    const methodNotAllowed = await fetch(`${appHttpUrl}/mcp/uploads/any-ticket`, { method: 'GET' });
    expect(methodNotAllowed.status).toBe(405);

    const userDenied = await fetch(`${appHttpUrl}/mcp/uploads/invalid-ticket`, {
      method: 'POST',
      headers: { Cookie: `physalis_session=${userBearerToken}`, 'Content-Length': String(bytes.length) },
      body: bytes,
    });
    expect(userDenied.status).toBe(401);

    await withMcp(api.mcpUrl, grant.token, async (mcp) => {
      expect(errorOf(await mcp.call('begin_upload', { ref: taskOutside.ref, name: 'outside.txt' })).code).toBe('not_found');

      const oversizeTicket = structured(
        await mcp.call('begin_upload', { ref: taskInside.ref, name: 'large.bin', contentType: 'application/octet-stream' }),
        BeginUploadToolOutput,
      );
      const oversizePath = new URL(oversizeTicket.uploadUrl).pathname;
      const tooLargeStatus = await new Promise<number>((resolve, reject) => {
        const req = httpRequest(
          {
            host: '127.0.0.1',
            port: api.port,
            path: oversizePath,
            method: 'POST',
            headers: { 'Content-Length': String(ATTACHMENT_MAX_BYTES + 1) },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on('error', reject);
        req.end();
      });
      expect(tooLargeStatus).toBe(413);
      const retried = await fetch(oversizeTicket.uploadUrl, { method: 'POST', headers: { 'Content-Length': String(bytes.length) }, body: bytes });
      expect(retried.status).toBe(201);

      const expiredTicket = structured(
        await mcp.call('begin_upload', { ref: taskInside.ref, name: 'expired.txt', contentType: 'text/plain' }),
        BeginUploadToolOutput,
      );
      const tBefore = clock.now();
      clock.set(new Date(tBefore.getTime() + 6 * 60_000));
      const expiredRes = await fetch(expiredTicket.uploadUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', 'Content-Length': String(bytes.length) },
        body: bytes,
      });
      expect(expiredRes.status).toBe(401);

      const okTicket = structured(
        await mcp.call('begin_upload', { ref: taskInside.ref, name: 'stream.txt', contentType: 'text/plain' }),
        BeginUploadToolOutput,
      );
      const ok = await fetch(okTicket.uploadUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', 'Content-Length': String(bytes.length) },
        body: bytes,
      });
      expect(ok.status).toBe(201);
      const body = AttachFileToolOutput.omit({ replayed: true, trace_id: true }).parse(await ok.json());
      expect(body.ownerRef).toBe(taskInside.ref);
      expect(body.attachment.file.name).toBe('stream.txt');

      const replayedTicketRes = await fetch(okTicket.uploadUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', 'Content-Length': String(bytes.length) },
        body: bytes,
      });
      expect(replayedTicketRes.status).toBe(401);

      const markdownTicket = structured(await mcp.call('begin_upload', { ref: taskInside.ref, name: 'notes.md' }), BeginUploadToolOutput);
      const other = structured(await mcp.call('begin_upload', { ref: taskInside.ref, name: 'another.md' }), BeginUploadToolOutput);
      expect(other).toMatchObject({ method: 'POST', name: 'another.md' });
      expect(other.uploadUrl).toContain('/mcp/uploads/');
      const { tools } = await mcp.client.listTools();
      expect(tools.find((tool) => tool.name === 'begin_upload')?.description).toContain('curl -X POST --data-binary @<file> "<uploadUrl>"');
      const markdown = await fetch(markdownTicket.uploadUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(bytes.length) },
        body: bytes,
      });
      expect(markdown.status).toBe(201);
      expect(AttachFileToolOutput.omit({ replayed: true, trace_id: true }).parse(await markdown.json()).attachment.file.mimeType).toBe('text/markdown');
    });

    await withMcp(apiNoS3.mcpUrl, grant.token, async (mcp) => {
      expect(errorOf(await mcp.call('begin_upload', { ref: taskInside.ref, name: 'no-s3.txt' })).code).toBe('storage_unavailable');
      expect(errorOf(await mcp.call('upload_attachment', { ref: taskInside.ref, name: 'x.txt', contentText: 'a', idempotencyKey: key() })).code).toBe('storage_unavailable');
    });

    let policyTicketUrl = '';
    await withMcp(api.mcpUrl, grant.token, async (mcp) => {
      policyTicketUrl = structured(
        await mcp.call('begin_upload', { ref: taskInside.ref, name: 'local-after.txt', contentType: 'text/plain' }),
        BeginUploadToolOutput,
      ).uploadUrl;
    });
    await coreWithS3.setSpaceAiPolicy({ workspaceId, actorId }, spaceId, { aiPolicy: 'local_only' }, key());
    try {
      const localOnly = await fetch(policyTicketUrl, {
        method: 'POST',
        headers: { 'Content-Length': String(bytes.length) },
        body: bytes,
      });
      expect(localOnly.status).toBe(403);
    } finally {
      await coreWithS3.setSpaceAiPolicy({ workspaceId, actorId }, spaceId, { aiPolicy: 'allowed' }, key());
    }
  });
});
