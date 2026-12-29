import { createHash } from 'node:crypto';
import { MCP_DOWNLOAD_TICKET_TTL_SECONDS, MCP_UPLOAD_INLINE_MAX_BYTES, MCP_UPLOAD_TICKET_TTL_SECONDS, validation } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  downloadTicketExpiresAt,
  generateMcpTicket,
  hashMcpTicket,
  isMcpTicket,
  normalizeAgentAttachFileInput,
  normalizeAgentBeginUploadInput,
  normalizeAgentDetachFileInput,
  normalizeAgentUploadAttachmentInput,
  targetKindOfLocator,
  uploadTicketExpiresAt,
} from './agent-attachments.ts';

const ATT_ID = '0194f3b4-ad97-74f9-821d-0000000000a1';

describe('agent attachments domain normalizers', () => {
  it('distinguishes task and doc target refs and normalizes attach/detach inputs', () => {
    expect(targetKindOfLocator('TASK-12')).toBe('task');
    expect(targetKindOfLocator('DOC-3')).toBe('doc');
    expect(targetKindOfLocator(ATT_ID)).toBeNull();

    expect(normalizeAgentAttachFileInput({ ref: 'TASK-7', fileRef: 'FILE-1' })).toEqual({
      ref: 'TASK-7',
      kind: 'task',
      fileRef: 'FILE-1',
    });
    expect(normalizeAgentAttachFileInput({ ref: 'DOC-2', fileRef: 'FILE-4' })).toEqual({
      ref: 'DOC-2',
      kind: 'doc',
      fileRef: 'FILE-4',
    });
    expect(() => normalizeAgentAttachFileInput({ ref: 'LIST-1', fileRef: 'FILE-1' })).toThrow(DomainFailure);
    expect(normalizeAgentAttachFileInput({ ref: ATT_ID, fileRef: ATT_ID })).toEqual({ ref: ATT_ID, kind: null, fileRef: ATT_ID });
    expect(() => normalizeAgentAttachFileInput({ ref: 'TASK-1', fileRef: 'TASK-1' })).toThrow(DomainFailure);

    expect(normalizeAgentDetachFileInput({ ref: 'TASK-7', attachmentId: ATT_ID })).toEqual({
      ref: 'TASK-7',
      kind: 'task',
      attachmentId: ATT_ID,
    });
    expect(normalizeAgentDetachFileInput({ ref: 'DOC-9', attachmentId: ATT_ID })).toEqual({
      ref: 'DOC-9',
      kind: 'doc',
      attachmentId: ATT_ID,
    });
    expect(() => normalizeAgentDetachFileInput({ ref: 'DOC-9', attachmentId: 'not-uuid' })).toThrow(DomainFailure);
  });

  it('normalizes UTF-8 text and canonical base64 inline uploads and detects MIME type', () => {
    const md = normalizeAgentUploadAttachmentInput({
      ref: 'TASK-1',
      name: 'notes.md',
      contentType: 'text/markdown',
      contentText: '# Summary\nDone.',
    });
    expect(md.kind).toBe('task');
    expect(md.mimeType).toBe('text/markdown');
    expect(md.sizeBytes).toBe(15);
    expect(md.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(md.bytes.toString('utf8')).toBe('# Summary\nDone.');

    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const pdf = normalizeAgentUploadAttachmentInput({
      ref: 'DOC-4',
      name: 'diagram.png',
      contentBase64: `  ${pngHeader.toString('base64')} \n`,
    });
    expect(pdf.kind).toBe('doc');
    expect(pdf.mimeType).toBe('image/png');
    expect(pdf.sizeBytes).toBe(10);
  });

  it('rejects empty files, invalid base64 and payloads over MCP_UPLOAD_INLINE_MAX_BYTES', () => {
    const capture = (fn: () => unknown) => {
      try {
        fn();
        throw new Error('expected failure');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainFailure);
        if (error instanceof DomainFailure) return error.error;
        throw error;
      }
    };

    expect(capture(() => normalizeAgentUploadAttachmentInput({ ref: 'TASK-1', name: 'empty.txt', contentText: '' }))).toEqual(
      validation([{ path: ['contentText'], code: 'empty_file' }]),
    );
    expect(capture(() => normalizeAgentUploadAttachmentInput({ ref: 'TASK-1', name: 'empty.bin', contentBase64: '' }))).toEqual(
      validation([{ path: ['contentBase64'], code: 'empty_file' }]),
    );
    expect(capture(() => normalizeAgentUploadAttachmentInput({ ref: 'TASK-1', name: 'bad.bin', contentBase64: '***' }))).toEqual(
      validation([{ path: ['contentBase64'], code: 'invalid_base64' }]),
    );
    expect(capture(() => normalizeAgentUploadAttachmentInput({ ref: 'TASK-1', name: 'bad2.bin', contentBase64: 'AB==' }))).toEqual(
      validation([{ path: ['contentBase64'], code: 'invalid_base64' }]),
    );
    expect(
      capture(() =>
        normalizeAgentUploadAttachmentInput({
          ref: 'TASK-1',
          name: 'huge.txt',
          contentText: 'a'.repeat(MCP_UPLOAD_INLINE_MAX_BYTES + 1),
        }),
      ),
    ).toEqual(validation([{ path: ['contentText'], code: 'file_too_large' }]));
    expect(
      capture(() =>
        normalizeAgentUploadAttachmentInput({
          ref: 'TASK-1',
          name: 'huge.bin',
          contentBase64: Buffer.alloc(MCP_UPLOAD_INLINE_MAX_BYTES + 1, 1).toString('base64'),
        }),
      ),
    ).toEqual(validation([{ path: ['contentBase64'], code: 'file_too_large' }]));
  });

  it('infers text MIME types from filename extension when contentText omits contentType and normalizes begin_upload', () => {
    expect(normalizeAgentUploadAttachmentInput({ ref: 'TASK-1', name: 'notes.md', contentText: '# Hi' }).mimeType).toBe('text/markdown');
    expect(normalizeAgentUploadAttachmentInput({ ref: 'TASK-1', name: 'GUIDE.MARKDOWN', contentText: 'text' }).mimeType).toBe('text/markdown');
    expect(normalizeAgentUploadAttachmentInput({ ref: 'TASK-1', name: 'rows.csv', contentText: 'a,b' }).mimeType).toBe('text/csv');
    expect(normalizeAgentUploadAttachmentInput({ ref: 'TASK-1', name: 'data.json', contentText: '{}' }).mimeType).toBe('application/json');
    expect(normalizeAgentUploadAttachmentInput({ ref: 'TASK-1', name: 'icon.svg', contentText: '<svg/>' }).mimeType).toBe('image/svg+xml');
    expect(normalizeAgentUploadAttachmentInput({ ref: 'TASK-1', name: 'plain.log', contentText: 'line', contentType: '   ' }).mimeType).toBe('text/plain');
    expect(normalizeAgentUploadAttachmentInput({ ref: 'TASK-1', name: 'README', contentText: 'hello' }).mimeType).toBe('text/plain');
    expect(normalizeAgentUploadAttachmentInput({ ref: 'TASK-1', name: 'statement.pdf', contentText: 'hello' }).mimeType).toBe('text/plain');
    expect(normalizeAgentUploadAttachmentInput({ ref: 'TASK-1', name: 'notes.md', contentText: 'hi', contentType: 'text/plain' }).mimeType).toBe('text/plain');

    expect(normalizeAgentBeginUploadInput({ ref: 'TASK-1', name: 'report.pdf', contentType: 'application/pdf' })).toEqual({
      ref: 'TASK-1',
      kind: 'task',
      name: 'report.pdf',
      contentType: 'application/pdf',
    });
    expect(normalizeAgentBeginUploadInput({ ref: 'DOC-2', name: 'notes.md' })).toEqual({
      ref: 'DOC-2',
      kind: 'doc',
      name: 'notes.md',
      contentType: null,
    });
    expect(() => normalizeAgentBeginUploadInput({ ref: 'LIST-1', name: 'x.txt' })).toThrow(DomainFailure);
    expect(normalizeAgentBeginUploadInput({ ref: ATT_ID, name: 'x.txt' })).toEqual({ ref: ATT_ID, kind: null, name: 'x.txt', contentType: null });
    expect(normalizeAgentUploadAttachmentInput({ ref: ATT_ID, name: 'x.txt', contentText: 'a' }).kind).toBeNull();
    expect(normalizeAgentDetachFileInput({ ref: ATT_ID, attachmentId: ATT_ID }).kind).toBeNull();
  });

  it('[core:upload-tickets] the ticket is 32 random bytes in base64url, its sha256 is what is stored, and it lasts the TTL', () => {
    const tickets = Array.from({ length: 20 }, () => generateMcpTicket());
    for (const ticket of tickets) {
      expect(ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(isMcpTicket(ticket)).toBe(true);
      expect(hashMcpTicket(ticket)).toBe(createHash('sha256').update(ticket).digest('hex'));
    }
    expect(new Set(tickets).size).toBe(20);
    expect(isMcpTicket('')).toBe(false);
    expect(isMcpTicket('a'.repeat(42))).toBe(false);
    expect(isMcpTicket(`${'a'.repeat(42)}+`)).toBe(false);
    const now = new Date('2026-11-26T12:00:00.000Z');
    expect(uploadTicketExpiresAt(now).getTime() - now.getTime()).toBe(MCP_UPLOAD_TICKET_TTL_SECONDS * 1000);
  });

  it('[core:download-tickets] the download ticket lasts its own TTL (5 minutes), counted from the moment it is minted', () => {
    const now = new Date('2026-12-09T12:00:00.000Z');
    expect(MCP_DOWNLOAD_TICKET_TTL_SECONDS).toBe(300);
    expect(downloadTicketExpiresAt(now).toISOString()).toBe('2026-12-09T12:05:00.000Z');
    expect(downloadTicketExpiresAt(now).getTime() - now.getTime()).toBe(MCP_DOWNLOAD_TICKET_TTL_SECONDS * 1000);
  });
});
