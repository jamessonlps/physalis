import {
  AddAttachmentInput,
  Attachment,
  DiscardFileResponse,
  FileResponse,
  ListAttachmentsOutput,
  RemoveAttachmentResponse,
} from '@physalis/contracts';
import { z } from '@hono/zod-openapi';

export const FileResponseSchema = FileResponse.extend({}).openapi('FileResponse');

export const AttachmentSchema = Attachment.extend({}).openapi('Attachment');

export const ListAttachmentsOutputSchema = ListAttachmentsOutput.extend({ items: z.array(AttachmentSchema) }).openapi('ListAttachmentsOutput');

export const AddAttachmentBodySchema = AddAttachmentInput.extend({}).openapi('AddAttachmentBody');

export const RemoveAttachmentResponseSchema = RemoveAttachmentResponse.extend({}).openapi('RemoveAttachmentResponse');

export const DiscardFileResponseSchema = DiscardFileResponse.extend({}).openapi('DiscardFileResponse');

export const OCTET_STREAM = { 'application/octet-stream': { schema: z.string().openapi({ type: 'string', format: 'binary' }) } } as const;
