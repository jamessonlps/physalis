import { describe, expect, it } from 'vitest';
import {
  AgentAttachFileInput,
  AgentAttachFileResponse,
  AgentDetachFileInput,
  AgentDetachFileResponse,
  AgentDownloadTicket,
  AgentFileText,
  AgentUploadAttachmentInput,
  AgentUploadTicket,
  AttachFileToolInput,
  AttachFileToolOutput,
  AttachmentTargetRef,
  BeginDownloadToolInput,
  BeginDownloadToolOutput,
  BeginUploadToolInput,
  BeginUploadToolOutput,
  DetachFileToolInput,
  DetachFileToolOutput,
  FILE_TEXT_EXTRACTIONS,
  MCP_ATTACHMENTS_MAX,
  MCP_DOWNLOAD_TICKET_TTL_SECONDS,
  MCP_DOWNLOAD_TICKETS_LIMIT,
  MCP_DOWNLOAD_TICKETS_PER_TOKEN_MAX,
  MCP_TOOL_NAMES,
  MCP_UPLOAD_INLINE_MAX_BYTES,
  MCP_UPLOAD_TICKET_PATTERN,
  MCP_UPLOAD_TICKET_TTL_SECONDS,
  MCP_UPLOAD_TICKETS_LIMIT,
  MCP_UPLOAD_TICKETS_PER_TOKEN_MAX,
  McpAttachment,
  ReadAttachmentToolInput,
  ReadAttachmentToolOutput,
  SESSION_WRITE_OPERATIONS,
  UndoDetail,
  UploadAttachmentToolInput,
  UploadAttachmentToolOutput,
} from './index.ts';

const ID = '019a0000-0000-7000-8000-000000001100';
const TRACE_ID = 'a'.repeat(32);
const KEY = 'attach-1';

const ATTACHMENT = {
  id: ID,
  file: { id: ID, ref: 'FILE-1', name: 'proposal.pdf', mimeType: 'application/pdf', sizeBytes: 1024 },
  author: { id: ID, kind: 'agent', name: 'Claude' },
  createdAt: '2026-11-25T12:00:00.000Z',
} as const;

describe('[contracts:agent-attachments] agent attachment schemas and MCP tools', () => {
  it('[contracts:agent-attachments] the four attachment tools sit in order in MCP_TOOL_NAMES and session writes include attachment operations', () => {
    const start = MCP_TOOL_NAMES.indexOf('attach_file');
    expect(MCP_TOOL_NAMES.slice(start, start + 4)).toEqual(['attach_file', 'detach_file', 'upload_attachment', 'begin_upload']);
    expect(SESSION_WRITE_OPERATIONS).toContain('add_attachment');
    expect(SESSION_WRITE_OPERATIONS).toContain('remove_attachment');
    expect(MCP_ATTACHMENTS_MAX).toBe(50);
    expect(MCP_UPLOAD_INLINE_MAX_BYTES).toBe(512 * 1024);
    expect(MCP_UPLOAD_TICKET_TTL_SECONDS).toBe(300);
    expect(BeginUploadToolInput.parse({ ref: 'TASK-1', name: 'spec.pdf', contentType: 'application/pdf' })).toEqual({
      ref: 'TASK-1',
      name: 'spec.pdf',
      contentType: 'application/pdf',
    });
    expect(
      BeginUploadToolOutput.parse({
        uploadUrl: 'http://127.0.0.1:3001/mcp/uploads/ticket-1',
        method: 'POST',
        expiresAt: '2026-11-26T12:05:00.000Z',
        maxBytes: 25 * 1024 * 1024,
        ownerRef: 'TASK-1',
        name: 'spec.pdf',
        trace_id: TRACE_ID,
      }).method,
    ).toBe('POST');
  });

  it('[contracts:upload-tickets] the upload ticket is a 43-character base64url secret with its deadline and target, at most 20 per token', () => {
    const ticket = { ticket: 'a'.repeat(43), expiresAt: '2026-11-26T12:05:00.000Z', ownerId: ID, ownerRef: 'DOC-2', name: 'notes.md', contentType: null };
    expect(AgentUploadTicket.parse(ticket)).toEqual(ticket);
    expect(AgentUploadTicket.safeParse({ ...ticket, ticket: 'a'.repeat(42) }).success).toBe(false);
    expect(AgentUploadTicket.safeParse({ ...ticket, ticket: `${'a'.repeat(42)}=` }).success).toBe(false);
    expect(AgentUploadTicket.safeParse({ ...ticket, ownerRef: 'LIST-2' }).success).toBe(false);
    expect(MCP_UPLOAD_TICKET_PATTERN.test('A-_9'.repeat(10) + 'abc')).toBe(true);
    expect(MCP_UPLOAD_TICKETS_PER_TOKEN_MAX).toBe(20);
    expect(MCP_UPLOAD_TICKETS_LIMIT).toBe('upload_tickets_limit');
  });

  it('[contracts:agent-attachments] AttachmentTargetRef accepts TASK-n and DOC-n and refuses anything else', () => {
    expect(AttachmentTargetRef.parse('TASK-1')).toBe('TASK-1');
    expect(AttachmentTargetRef.parse('DOC-12')).toBe('DOC-12');
    for (const bad of ['FILE-1', 'TASK-0', 'DOC-02', ID, 'task-1']) {
      expect(AttachmentTargetRef.safeParse(bad).success).toBe(false);
    }
  });

  it('[contracts:agent-attachments] attach_file, detach_file and McpAttachment validate ids, refs and outputs', () => {
    expect(McpAttachment.parse(ATTACHMENT)).toEqual(ATTACHMENT);
    expect(AgentAttachFileInput.parse({ ref: 'TASK-3', fileRef: 'FILE-2' })).toEqual({ ref: 'TASK-3', fileRef: 'FILE-2' });
    expect(AgentAttachFileInput.safeParse({ ref: 'TASK-3', fileRef: 'DOC-2' }).success).toBe(false);
    expect(AgentDetachFileInput.parse({ ref: 'DOC-4', attachmentId: ID })).toEqual({ ref: 'DOC-4', attachmentId: ID });
    expect(AgentDetachFileInput.safeParse({ ref: 'DOC-4', attachmentId: 'bad' }).success).toBe(false);

    const attachOut = { ownerId: ID, ownerRef: 'TASK-3', attachment: ATTACHMENT };
    expect(AgentAttachFileResponse.parse(attachOut)).toEqual(attachOut);
    expect(AttachFileToolInput.parse({ ref: 'TASK-3', fileRef: 'FILE-2', idempotencyKey: KEY })).toEqual({ ref: 'TASK-3', fileRef: 'FILE-2', idempotencyKey: KEY });
    expect(AttachFileToolOutput.parse({ ...attachOut, replayed: false, trace_id: TRACE_ID })).toEqual({ ...attachOut, replayed: false, trace_id: TRACE_ID });

    const detachOut = { ownerId: ID, ownerRef: 'DOC-4', attachmentId: ID };
    expect(AgentDetachFileResponse.parse(detachOut)).toEqual(detachOut);
    expect(DetachFileToolInput.parse({ ref: 'DOC-4', attachmentId: ID, idempotencyKey: KEY })).toEqual({ ref: 'DOC-4', attachmentId: ID, idempotencyKey: KEY });
    expect(DetachFileToolOutput.parse({ ...detachOut, replayed: true, trace_id: TRACE_ID })).toEqual({ ...detachOut, replayed: true, trace_id: TRACE_ID });
  });

  it('[contracts:agent-attachments] upload_attachment requires exactly one of contentText or contentBase64 and trims name', () => {
    expect(AgentUploadAttachmentInput.parse({ ref: 'TASK-1', name: '  notes.md  ', contentText: '# Notes' })).toEqual({
      ref: 'TASK-1',
      name: 'notes.md',
      contentText: '# Notes',
    });
    expect(UploadAttachmentToolInput.parse({ ref: 'DOC-1', name: 'a.bin', contentType: 'application/octet-stream', contentBase64: 'AQID', idempotencyKey: KEY })).toEqual({
      ref: 'DOC-1',
      name: 'a.bin',
      contentType: 'application/octet-stream',
      contentBase64: 'AQID',
      idempotencyKey: KEY,
    });
    expect(UploadAttachmentToolOutput.parse({ ownerId: ID, ownerRef: 'DOC-1', attachment: ATTACHMENT, replayed: false, trace_id: TRACE_ID })).toMatchObject({
      ownerId: ID,
      ownerRef: 'DOC-1',
    });

    const missing = AgentUploadAttachmentInput.safeParse({ ref: 'TASK-1', name: 'empty.txt' });
    expect(missing.success).toBe(false);
    expect(missing.error?.issues[0]?.path).toEqual(['contentText']);

    const both = AgentUploadAttachmentInput.safeParse({ ref: 'TASK-1', name: 'both.txt', contentText: 'a', contentBase64: 'YQ==' });
    expect(both.success).toBe(false);
    expect(both.error?.issues[0]?.path).toEqual(['contentBase64']);
  });

  it('[contracts:agent-attachments] UndoDetail accepts attachment detail', () => {
    expect(UndoDetail.parse({ kind: 'attachment', name: 'contract.pdf' })).toEqual({ kind: 'attachment', name: 'contract.pdf' });
  });
});

const FILE_SUMMARY = ATTACHMENT.file;

describe('[contracts:download-tickets] begin_download and read_attachment', () => {
  it('[contracts:download-tickets] the constants, and the two tools come right before the three tools of the link between a task and a doc, in that order', () => {
    expect(MCP_DOWNLOAD_TICKET_TTL_SECONDS).toBe(300);
    expect(MCP_DOWNLOAD_TICKETS_PER_TOKEN_MAX).toBe(20);
    expect(MCP_DOWNLOAD_TICKETS_LIMIT).toBe('download_tickets_limit');
    expect(MCP_TOOL_NAMES.slice(-5, -3)).toEqual(['begin_download', 'read_attachment']);
    expect(MCP_TOOL_NAMES).toHaveLength(59);
  });

  it('[contracts:download-tickets] both inputs take the file by id or by FILE-n and refuse TASK-1, FILE-0 and an empty text; the cursor is optional', () => {
    for (const schema of [BeginDownloadToolInput, ReadAttachmentToolInput]) {
      expect(schema.parse({ fileRef: ID })).toEqual({ fileRef: ID });
      expect(schema.parse({ fileRef: 'FILE-3' })).toEqual({ fileRef: 'FILE-3' });
      for (const fileRef of ['TASK-1', 'DOC-1', 'FILE-0', 'FILE-', '', 'file-3', 'not-a-uuid']) {
        expect(schema.safeParse({ fileRef }).success).toBe(false);
      }
      expect(schema.safeParse({}).success).toBe(false);
    }
    expect(ReadAttachmentToolInput.parse({ fileRef: 'FILE-3', cursor: 'abc' })).toEqual({ fileRef: 'FILE-3', cursor: 'abc' });
    expect(ReadAttachmentToolInput.safeParse({ fileRef: 'FILE-3', cursor: '' }).success).toBe(false);
    expect(BeginDownloadToolInput.parse({ fileRef: 'FILE-3', cursor: 'abc' })).toEqual({ fileRef: 'FILE-3' });
    expect(AgentAttachFileInput.shape.fileRef.description).toBe(BeginDownloadToolInput.shape.fileRef.description);
    expect(ReadAttachmentToolInput.shape.fileRef.description).toBe(BeginDownloadToolInput.shape.fileRef.description);
  });

  it('[contracts:download-tickets] the begin_download output is the GET url, its deadline and the file; the ticket of the core has the format of the upload one', () => {
    const output = {
      downloadUrl: 'http://127.0.0.1:3001/mcp/downloads/ticket-1',
      method: 'GET',
      expiresAt: '2026-12-09T12:05:00.000Z',
      file: FILE_SUMMARY,
      trace_id: TRACE_ID,
    };
    expect(BeginDownloadToolOutput.parse(output)).toEqual(output);
    for (const invalid of [{ ...output, method: 'POST' }, { ...output, downloadUrl: 'not a url' }, { ...output, file: { ...FILE_SUMMARY, sizeBytes: 0 } }, { ...output, trace_id: 'x' }]) {
      expect(BeginDownloadToolOutput.safeParse(invalid).success).toBe(false);
    }
    const ticket = 'A-_9'.repeat(10) + 'abc';
    expect(AgentDownloadTicket.parse({ ticket, expiresAt: output.expiresAt, file: FILE_SUMMARY }).ticket).toBe(ticket);
    expect(AgentDownloadTicket.safeParse({ ticket: 'short', expiresAt: output.expiresAt, file: FILE_SUMMARY }).success).toBe(false);
  });

  it('[contracts:download-tickets] the read_attachment output is a page of the text with the position in code points; extraction is the closed list', () => {
    expect(FILE_TEXT_EXTRACTIONS).toEqual(['pending', 'text', 'empty', 'unsupported', 'too_large', 'failed']);
    const page = { file: FILE_SUMMARY, extraction: 'text', truncated: false, text: 'abc', offset: 0, totalLength: 6, nextCursor: 'next', trace_id: TRACE_ID };
    expect(ReadAttachmentToolOutput.parse(page)).toEqual(page);
    expect(ReadAttachmentToolOutput.parse({ ...page, nextCursor: null }).nextCursor).toBeNull();
    for (const extraction of FILE_TEXT_EXTRACTIONS) expect(ReadAttachmentToolOutput.safeParse({ ...page, extraction }).success).toBe(true);
    for (const invalid of [{ ...page, extraction: 'ocr' }, { ...page, offset: -1 }, { ...page, totalLength: -1 }, { ...page, truncated: 'no' }, { ...page, trace_id: 'x' }]) {
      expect(ReadAttachmentToolOutput.safeParse(invalid).success).toBe(false);
    }
    const text = { file: FILE_SUMMARY, extraction: 'pending', truncated: false, generation: null, text: '' };
    expect(AgentFileText.parse(text)).toEqual(text);
    expect(AgentFileText.safeParse({ ...text, generation: 0 }).success).toBe(false);
  });
});
