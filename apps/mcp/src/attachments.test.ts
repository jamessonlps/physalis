import {
  ATTACHMENT_MAX_BYTES,
  AttachmentId,
  AttachmentTargetRef,
  BeginUploadToolOutput,
  ErrorResponse,
  FileId,
  forbidden,
  GetItemDocResult,
  GetItemToolResult,
  MCP_TOOL_NAMES,
  validation,
  type AgentAttachFileResponse,
  type AgentDetachFileResponse,
  type AgentUploadTicket,
  type Attachment,
} from '@physalis/contracts';
import { DomainFailure, StorageFailure } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AGENT_ACTOR_ID, DOC_ID, docOutput, TASK, WORKSPACE_ID } from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, listTools, MCP_URL } from '../test-kit/harness.ts';
import { MCP_UPLOADS_PREFIX } from './deps.ts';

const ATT_ID = AttachmentId.parse('019a0000-0000-7000-8000-000000009001');
const FILE_ID = FileId.parse('019a0000-0000-7000-8000-000000009002');
const DOC_ITEM = docOutput();

const SAMPLE_ATT: Attachment = {
  id: ATT_ID,
  ownerId: TASK.id,
  file: { id: FILE_ID, ref: 'FILE-1', name: 'proposal.pdf', mimeType: 'application/pdf', sizeBytes: 1024 },
  author: { id: AGENT_ACTOR_ID, kind: 'agent', name: 'Claude' },
  createdAt: '2026-11-06T12:00:00.000Z',
};

const MCP_SAMPLE_ATT = {
  id: ATT_ID,
  file: SAMPLE_ATT.file,
  author: SAMPLE_ATT.author,
  createdAt: SAMPLE_ATT.createdAt,
};

const TICKET = 'Tk3_upload-ticket-for-tests-0123456789abcd';
const TICKET_DATA: AgentUploadTicket = {
  ticket: TICKET,
  expiresAt: '2026-11-06T12:05:00.000Z',
  ownerId: TASK.id,
  ownerRef: AttachmentTargetRef.parse(TASK.ref),
  name: 'report.pdf',
  contentType: 'application/pdf',
};

describe('[mcp:attachments] attach_file, detach_file, upload_attachment, begin_upload and POST /mcp/uploads/:ticket', () => {
  it('[mcp:attachments] get_item includes active attachments on tasks and docs', async () => {
    const { app } = createTestMcp({
      core: {
        getTask: () => Promise.resolve(TASK),
        listTaskTags: () => Promise.resolve({ taskId: TASK.id, items: [] }),
        listSubtasks: () => Promise.resolve({ taskId: TASK.id, items: [] }),
        getDoc: () => Promise.resolve(DOC_ITEM),
        listItemAttachments: (_ctx, ownerId) => Promise.resolve({ items: [{ ...SAMPLE_ATT, ownerId }] }),
      },
    });

    const taskRes = await callTool(app, 'get_item', { ref: TASK.ref });
    expect(GetItemToolResult.parse(taskRes.structuredContent)).toMatchObject({ attachments: [MCP_SAMPLE_ATT] });
    expect(GetItemToolResult.parse(taskRes.structuredContent)).toMatchObject({ attachments: [{ file: { ref: 'FILE-1', name: 'proposal.pdf', mimeType: 'application/pdf', sizeBytes: 1024 } }] });
    expect(z.array(z.unknown()).parse(taskRes.structuredContent?.['attachments'])).toHaveLength(1);

    const docRes = await callTool(app, 'get_item', { ref: DOC_ITEM.ref });
    expect(GetItemDocResult.parse(docRes.structuredContent).doc.attachments).toEqual([MCP_SAMPLE_ATT]);
    expect(GetItemDocResult.parse(docRes.structuredContent).doc.attachments).toHaveLength(1);
  });

  it('[mcp:attachments] attach_file, detach_file, upload_attachment and begin_upload sit in order in MCP_TOOL_NAMES and forward to the core', async () => {
    const start = MCP_TOOL_NAMES.indexOf('attach_file');
    expect(MCP_TOOL_NAMES.slice(start, start + 4)).toEqual(['attach_file', 'detach_file', 'upload_attachment', 'begin_upload']);

    const attachResponse: AgentAttachFileResponse = {
      ownerId: TASK.id,
      ownerRef: TASK.ref,
      attachment: MCP_SAMPLE_ATT,
    };
    const detachResponse: AgentDetachFileResponse = {
      ownerId: DOC_ID,
      ownerRef: DOC_ITEM.ref,
      attachmentId: ATT_ID,
    };
    const agentAttachFile = vi.fn(() => Promise.resolve({ response: attachResponse, replayed: false }));
    const agentDetachFile = vi.fn(() => Promise.resolve({ response: detachResponse, replayed: true }));
    const agentUploadAttachment = vi.fn(() => Promise.resolve({ response: attachResponse, replayed: false }));
    const agentBeginUpload = vi.fn(() => Promise.resolve(TICKET_DATA));

    const { app } = createTestMcp({
      core: { agentAttachFile, agentDetachFile, agentUploadAttachment, agentBeginUpload },
    });

    const attached = await callTool(app, 'attach_file', { ref: TASK.ref, fileRef: 'FILE-1', idempotencyKey: 'k-attach' });
    expect(attached.isError).toBeUndefined();
    expect(agentAttachFile).toHaveBeenCalledTimes(1);
    expect(attached.structuredContent).toEqual({ ...attachResponse, replayed: false, trace_id: attached.structuredContent?.['trace_id'] });

    const detached = await callTool(app, 'detach_file', { ref: DOC_ITEM.ref, attachmentId: ATT_ID, idempotencyKey: 'k-detach' });
    expect(detached.isError).toBeUndefined();
    expect(agentDetachFile).toHaveBeenCalledTimes(1);
    expect(detached.structuredContent).toEqual({ ...detachResponse, replayed: true, trace_id: detached.structuredContent?.['trace_id'] });

    const uploaded = await callTool(app, 'upload_attachment', {
      ref: TASK.ref,
      name: 'notes.md',
      contentType: 'text/markdown',
      contentText: '# Hi',
      idempotencyKey: 'k-upload',
    });
    expect(uploaded.isError).toBeUndefined();
    expect(agentUploadAttachment).toHaveBeenCalledTimes(1);
    expect(uploaded.structuredContent).toEqual({ ...attachResponse, replayed: false, trace_id: uploaded.structuredContent?.['trace_id'] });

    const begun = await callTool(app, 'begin_upload', {
      ref: TASK.ref,
      name: 'report.pdf',
      contentType: 'application/pdf',
    });
    expect(begun.isError).toBeUndefined();
    expect(agentBeginUpload).toHaveBeenCalledTimes(1);
    const parsedBegin = BeginUploadToolOutput.parse(begun.structuredContent);
    expect(parsedBegin.uploadUrl).toBe(`${new URL(MCP_URL).origin}${MCP_UPLOADS_PREFIX}/${TICKET}`);
    expect(parsedBegin.expiresAt).toBe(TICKET_DATA.expiresAt);
    expect(parsedBegin.method).toBe('POST');
    expect(parsedBegin.maxBytes).toBe(ATTACHMENT_MAX_BYTES);
    expect(parsedBegin.ownerRef).toBe(TASK.ref);
    expect(parsedBegin.name).toBe('report.pdf');
    const description = (await listTools(app)).find((tool) => tool.name === 'begin_upload')?.description ?? '';
    expect(description).toContain('`curl -X POST --data-binary @<file> "<uploadUrl>"`');
    expect(description).toContain('only add `-H "Content-Type: <type>"` when you know the exact type');
    expect(JSON.stringify(begun.structuredContent)).not.toContain('Content-Type');
  });

  it('[mcp:attachments] POST /mcp/uploads/:ticket hands the ticket, the declared type and size and the body to the core; 401 when the core does not accept the ticket, 413 before claiming, 405 for other methods, and errors mapped', async () => {
    const uploadResponse: AgentAttachFileResponse = {
      ownerId: TASK.id,
      ownerRef: TASK.ref,
      attachment: MCP_SAMPLE_ATT,
    };
    const agentUploadByTicket = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(uploadResponse)
      .mockResolvedValueOnce(uploadResponse)
      .mockRejectedValueOnce(new DomainFailure(validation([{ path: ['header', 'content-length'], code: 'invalid' }])))
      .mockRejectedValueOnce(new DomainFailure(forbidden()))
      .mockRejectedValueOnce(new StorageFailure('unavailable'))
      .mockRejectedValueOnce(new Error('db blew up'));

    const { app, logs, clock } = createTestMcp({ core: { agentUploadByTicket } });
    const path = `${MCP_UPLOADS_PREFIX}/${TICKET}`;

    const getRes = await Promise.resolve(app.request(path, { method: 'GET' }));
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get('Allow')).toBe('POST');

    const oversizeRes = await Promise.resolve(app.request(path, { method: 'POST', headers: { 'Content-Length': String(ATTACHMENT_MAX_BYTES + 1) }, body: 'x' }));
    expect(oversizeRes.status).toBe(413);
    expect(ErrorResponse.parse(await oversizeRes.json()).error.code).toBe('payload_too_large');
    expect(agentUploadByTicket).not.toHaveBeenCalled();

    const refused = await Promise.resolve(app.request(path, { method: 'POST', body: 'hello' }));
    expect(refused.status).toBe(401);
    expect(ErrorResponse.parse(await refused.json()).error.code).toBe('unauthenticated');

    const okRes = await Promise.resolve(app.request(path, { method: 'POST', headers: { 'Content-Type': 'text/csv', 'Content-Length': '5' }, body: 'a,b,c' }));
    expect(okRes.status).toBe(201);
    const body = z.looseObject({ trace_id: z.string() }).parse(await okRes.json());
    expect(body).toMatchObject({ ...uploadResponse });
    expect(agentUploadByTicket.mock.calls[1]?.[0]).toBe(TICKET);
    expect(agentUploadByTicket.mock.calls[1]?.[1]).toMatchObject({ contentType: 'text/csv', contentLength: 5 });
    expect(agentUploadByTicket.mock.calls[1]?.[2]).toEqual({ traceId: body.trace_id, now: clock.now() });

    const bare = await Promise.resolve(app.request(path, { method: 'POST' }));
    expect(bare.status).toBe(201);
    expect(agentUploadByTicket.mock.calls[2]?.[1]).toMatchObject({ contentType: null, contentLength: null });

    const invalidLength = await Promise.resolve(app.request(path, { method: 'POST', headers: { 'Content-Length': 'abc' }, body: 'a' }));
    expect(invalidLength.status).toBe(422);
    expect(agentUploadByTicket.mock.calls[3]?.[1]).toMatchObject({ contentLength: Number.NaN });

    expect((await Promise.resolve(app.request(path, { method: 'POST', body: 'a' }))).status).toBe(403);
    expect((await Promise.resolve(app.request(path, { method: 'POST', body: 'a' }))).status).toBe(503);
    const errUnexpected = await Promise.resolve(app.request(path, { method: 'POST', body: 'a' }));
    expect(errUnexpected.status).toBe(500);
    expect(logs.text()).toContain('unexpected error in /mcp/uploads');
    expect(WORKSPACE_ID).toBeTruthy();
  });
});
