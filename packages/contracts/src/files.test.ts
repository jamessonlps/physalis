import { describe, expect, it } from 'vitest';
import {
  ActivityDetail,
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_OPERATIONS,
  AddAttachmentInput,
  Attachment,
  DISCARD_FILE_OPERATION,
  DOMAIN_RESOURCES,
  DiscardFileResponse,
  ERROR_CODES,
  ErrorResponse,
  FILE_CLEANUP_QUEUE,
  FILE_NAME_MAX,
  FileCleanupPayload,
  JOB_PAYLOAD_VERSION,
  FileName,
  FileResponse,
  ListAttachmentsOutput,
  RemoveAttachmentResponse,
} from './index.ts';

const FILE = '019a0000-0000-7000-8000-000000007001';
const ATTACHMENT = '019a0000-0000-7000-8000-000000007002';
const OWNER = '019a0000-0000-7000-8000-000000002001';
const ACTOR = '019a0000-0000-7000-8000-000000001002';
const SHA = 'a'.repeat(64);

const FILE_RESPONSE = {
  id: FILE,
  ref: 'FILE-1',
  name: 'report.pdf',
  mimeType: 'application/pdf',
  sizeBytes: 2048,
  sha256: SHA,
  createdAt: '2026-11-18T12:00:00.000Z',
};

const ATTACHMENT_VALUE = {
  id: ATTACHMENT,
  ownerId: OWNER,
  file: { id: FILE, ref: 'FILE-1', name: 'report.pdf', mimeType: 'application/pdf', sizeBytes: 2048 },
  author: { id: ACTOR, kind: 'user', name: 'Dev' },
  createdAt: '2026-11-18T12:00:00.000Z',
};

describe('file and attachment contracts', () => {
  it('[contracts:attachments] an empty name, only spaces, above 255 characters or with a control character is refused; the rest passes trimmed', () => {
    for (const invalid of ['', '   ', 'a'.repeat(FILE_NAME_MAX + 1), 'a\nb', 'a\u0000b', 'a\u007fb', 'a\u0085b', '\tx\u0001']) {
      expect(FileName.safeParse(invalid).success, JSON.stringify(invalid)).toBe(false);
    }
    const controlChar = FileName.safeParse('a\u0000b');
    expect(controlChar.success ? [] : controlChar.error.issues.map((issue) => issue.message)).toEqual(['File name cannot contain control characters.']);
    expect(FileName.parse('  final report.pdf  ')).toBe('final report.pdf');
    expect(FileName.parse('a'.repeat(FILE_NAME_MAX))).toHaveLength(FILE_NAME_MAX);
    expect(FileName.parse('日本語 ファイル.txt')).toBe('日本語 ファイル.txt');
  });

  it('[contracts:attachments] the limit is 25 MiB and FileResponse requires a size between 1 and the limit, sha256 in hex and a type in the database format', () => {
    expect(ATTACHMENT_MAX_BYTES).toBe(25 * 1024 * 1024);
    expect(FileResponse.parse(FILE_RESPONSE)).toEqual(FILE_RESPONSE);
    for (const invalid of [
      { ...FILE_RESPONSE, sizeBytes: 0 },
      { ...FILE_RESPONSE, sizeBytes: ATTACHMENT_MAX_BYTES + 1 },
      { ...FILE_RESPONSE, sha256: 'xyz' },
      { ...FILE_RESPONSE, mimeType: 'Image/PNG' },
      { ...FILE_RESPONSE, mimeType: 'no-slash' },
      { ...FILE_RESPONSE, ref: 'DOC-1' },
      { ...FILE_RESPONSE, id: 'not-a-uuid' },
    ]) {
      expect(FileResponse.safeParse(invalid).success).toBe(false);
    }
    expect(FileResponse.parse({ ...FILE_RESPONSE, sizeBytes: ATTACHMENT_MAX_BYTES }).sizeBytes).toBe(ATTACHMENT_MAX_BYTES);
  });

  it('[contracts:attachments] Attachment accepts a person author, the list carries the items and linking asks only for the fileId', () => {
    expect(Attachment.parse(ATTACHMENT_VALUE)).toEqual(ATTACHMENT_VALUE);
    expect(Attachment.safeParse({ ...ATTACHMENT_VALUE, author: { id: ACTOR, kind: 'robot', name: 'x' } }).success).toBe(false);
    expect(Attachment.safeParse({ ...ATTACHMENT_VALUE, ownerId: 'TASK-1' }).success).toBe(false);
    expect(ListAttachmentsOutput.parse({ items: [ATTACHMENT_VALUE] }).items).toHaveLength(1);
    expect(AddAttachmentInput.parse({ fileId: FILE })).toEqual({ fileId: FILE });
    expect(AddAttachmentInput.safeParse({}).success).toBe(false);
    expect(AddAttachmentInput.safeParse({ fileId: 'x' }).success).toBe(false);
    expect(RemoveAttachmentResponse.parse({ id: ATTACHMENT })).toEqual({ id: ATTACHMENT });
    expect(DiscardFileResponse.parse({ id: FILE })).toEqual({ id: FILE });
  });

  it('[contracts:attachments] the operations, the resources, the storage_unavailable code and the attachment detail exist', () => {
    expect(ATTACHMENT_OPERATIONS).toEqual(['add_attachment', 'remove_attachment']);
    expect(DISCARD_FILE_OPERATION).toBe('discard_file');
    expect(DOMAIN_RESOURCES).toContain('file');
    expect(DOMAIN_RESOURCES).toContain('attachment');
    expect(ERROR_CODES).toContain('storage_unavailable');
    expect(ErrorResponse.safeParse({ error: { code: 'storage_unavailable', message: 'x', traceId: 'a'.repeat(32) } }).success).toBe(true);
    expect(ActivityDetail.parse({ kind: 'attachment', attachmentId: ATTACHMENT, name: 'report.pdf' })).toEqual({
      kind: 'attachment',
      attachmentId: ATTACHMENT,
      name: 'report.pdf',
    });
    expect(ActivityDetail.safeParse({ kind: 'attachment', attachmentId: 'x', name: 'a' }).success).toBe(false);
  });

  it('[contracts:attachments] the cleanup queue is called file-cleanup and the payload is the base one (version and workspace)', () => {
    expect(FILE_CLEANUP_QUEUE).toBe('file-cleanup');
    const payload = { version: JOB_PAYLOAD_VERSION, workspaceId: OWNER };
    expect(FileCleanupPayload.parse(payload)).toEqual(payload);
    expect(FileCleanupPayload.safeParse({ ...payload, version: 2 }).success).toBe(false);
    expect(FileCleanupPayload.safeParse({ version: JOB_PAYLOAD_VERSION }).success).toBe(false);
  });
});
