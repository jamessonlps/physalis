import './zod-runtime.ts';
import { z } from 'zod';
import { ATTACHMENT_MAX_BYTES, FileMimeType, FileName } from './files.ts';
import { AttachmentId, DocRef, FileId, FileIdOrRef, FileRef, ItemIdOrRef, TaskRef } from './ids.ts';
import { ActivityActor } from './reads.ts';
import { IsoDateTime } from './tasks.ts';

export const MCP_ATTACHMENTS_MAX = 50;

export const MCP_UPLOAD_INLINE_MAX_BYTES = 512 * 1024;

export const MCP_UPLOAD_TICKET_TTL_SECONDS = 300;

export const MCP_UPLOAD_TICKETS_PER_TOKEN_MAX = 20;

export const MCP_UPLOAD_TICKETS_LIMIT = 'upload_tickets_limit';

export const MCP_UPLOAD_TICKET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export const MCP_DOWNLOAD_TICKET_TTL_SECONDS = 300;

export const MCP_DOWNLOAD_TICKETS_PER_TOKEN_MAX = 20;

export const MCP_DOWNLOAD_TICKETS_LIMIT = 'download_tickets_limit';

export const FILE_TEXT_EXTRACTIONS = ['pending', 'text', 'empty', 'unsupported', 'too_large', 'failed'] as const;
export const FileTextExtraction = z.enum(FILE_TEXT_EXTRACTIONS);
export type FileTextExtraction = z.infer<typeof FileTextExtraction>;

export const AttachmentTargetRef = z.union([TaskRef, DocRef]);
export type AttachmentTargetRef = z.infer<typeof AttachmentTargetRef>;

const AttachmentTarget = ItemIdOrRef.describe('The target item: a task or a doc, by its id (UUID) or its ref (TASK-12, DOC-7).');

export const McpFileSummary = z.object({
  id: FileId,
  ref: FileRef,
  name: z.string(),
  mimeType: FileMimeType,
  sizeBytes: z.int().min(1).max(ATTACHMENT_MAX_BYTES),
});
export type McpFileSummary = z.infer<typeof McpFileSummary>;

export const McpAttachment = z.object({
  id: AttachmentId,
  file: McpFileSummary,
  author: ActivityActor,
  createdAt: IsoDateTime,
});
export type McpAttachment = z.infer<typeof McpAttachment>;

const AttachmentFileRef = FileIdOrRef.describe('The file: its id (UUID) or its ref (FILE-3); an available file within your reach.');

export const AgentAttachFileInput = z.object({
  ref: AttachmentTarget,
  fileRef: AttachmentFileRef,
});
export type AgentAttachFileInput = z.input<typeof AgentAttachFileInput>;

export const AgentAttachFileResponse = z.object({
  ownerId: z.uuid(),
  ownerRef: AttachmentTargetRef,
  attachment: McpAttachment,
});
export type AgentAttachFileResponse = z.infer<typeof AgentAttachFileResponse>;

export const AgentDetachFileInput = z.object({
  ref: AttachmentTarget,
  attachmentId: AttachmentId.describe('The attachment id, as get_item (attachments) or attach_file returned it.'),
});
export type AgentDetachFileInput = z.input<typeof AgentDetachFileInput>;

export const AgentDetachFileResponse = z.object({
  ownerId: z.uuid(),
  ownerRef: AttachmentTargetRef,
  attachmentId: AttachmentId,
});
export type AgentDetachFileResponse = z.infer<typeof AgentDetachFileResponse>;

export const AgentUploadAttachmentInput = z
  .object({
    ref: AttachmentTarget,
    name: FileName.describe('The file name (1 to 255 characters, no control characters), such as "report.pdf" or "notes.md".'),
    contentType: z.string().max(255).optional().describe('Optional MIME type (e.g. text/markdown, text/plain, application/pdf).'),
    contentText: z.string().optional().describe('UTF-8 text content of the file (mutually exclusive with contentBase64).'),
    contentBase64: z.string().optional().describe('Base64-encoded binary content of the file, up to 512 KiB decoded (mutually exclusive with contentText).'),
  })
  .superRefine((value, context) => {
    const hasText = value.contentText !== undefined;
    const hasBase64 = value.contentBase64 !== undefined;
    if (!hasText && !hasBase64) {
      context.issues.push({ code: 'custom', input: value, path: ['contentText'], message: 'Provide either contentText or contentBase64.' });
      return;
    }
    if (hasText && hasBase64) {
      context.issues.push({ code: 'custom', input: value, path: ['contentBase64'], message: 'Provide either contentText or contentBase64, not both.' });
    }
  });
export type AgentUploadAttachmentInput = z.input<typeof AgentUploadAttachmentInput>;

export const AgentBeginUploadInput = z.object({
  ref: AttachmentTarget,
  name: FileName.describe('The file name (1 to 255 characters, no control characters), such as "proposal.pdf" or "report.csv".'),
  contentType: z.string().max(255).optional().describe('Optional MIME type hint when the request sent to the URL omits Content-Type.'),
});
export type AgentBeginUploadInput = z.input<typeof AgentBeginUploadInput>;

export const AgentUploadTicket = z.object({
  ticket: z.string().regex(MCP_UPLOAD_TICKET_PATTERN),
  expiresAt: IsoDateTime,
  ownerId: z.uuid(),
  ownerRef: AttachmentTargetRef,
  name: z.string(),
  contentType: z.string().nullable(),
});
export type AgentUploadTicket = z.infer<typeof AgentUploadTicket>;

export const AgentFileReadInput = z.object({ fileRef: AttachmentFileRef });
export type AgentFileReadInput = z.input<typeof AgentFileReadInput>;

export const AgentDownloadTicket = z.object({
  ticket: z.string().regex(MCP_UPLOAD_TICKET_PATTERN),
  expiresAt: IsoDateTime,
  file: McpFileSummary,
});
export type AgentDownloadTicket = z.infer<typeof AgentDownloadTicket>;

export const AgentFileText = z.object({
  file: McpFileSummary,
  extraction: FileTextExtraction,
  truncated: z.boolean(),
  generation: z.int().min(1).nullable(),
  text: z.string(),
});
export type AgentFileText = z.infer<typeof AgentFileText>;
