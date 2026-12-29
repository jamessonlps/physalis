import './zod-runtime.ts';
import { z } from 'zod';
import { ActivityActor } from './reads.ts';
import { AttachmentId, FileId, FileRef } from './ids.ts';
import { IsoDateTime } from './tasks.ts';

export const ATTACHMENT_MAX_BYTES = 26214400;
export const FILE_NAME_MAX = 255;

export const ADD_ATTACHMENT_OPERATION = 'add_attachment';
export const REMOVE_ATTACHMENT_OPERATION = 'remove_attachment';
export const ATTACHMENT_OPERATIONS = [ADD_ATTACHMENT_OPERATION, REMOVE_ATTACHMENT_OPERATION] as const;
export const AttachmentOperation = z.enum(ATTACHMENT_OPERATIONS);
export type AttachmentOperation = z.infer<typeof AttachmentOperation>;
export const DISCARD_FILE_OPERATION = 'discard_file';

const CONTROL_CHARACTERS = /\p{Cc}/u;

export const FileName = z
  .string()
  .trim()
  .min(1)
  .max(FILE_NAME_MAX)
  .refine((value) => !CONTROL_CHARACTERS.test(value), { error: 'File name cannot contain control characters.' });
export type FileName = z.infer<typeof FileName>;

export const FileMimeType = z.string().max(255).regex(/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/);
export type FileMimeType = z.infer<typeof FileMimeType>;

export const FileResponse = z.object({
  id: FileId,
  ref: FileRef,
  name: z.string(),
  mimeType: FileMimeType,
  sizeBytes: z.int().min(1).max(ATTACHMENT_MAX_BYTES),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  createdAt: IsoDateTime,
});
export type FileResponse = z.infer<typeof FileResponse>;

export const Attachment = z.object({
  id: AttachmentId,
  ownerId: z.uuid(),
  file: z.object({
    id: FileId,
    ref: FileRef,
    name: z.string(),
    mimeType: FileMimeType,
    sizeBytes: z.int().min(1).max(ATTACHMENT_MAX_BYTES),
  }),
  author: ActivityActor,
  createdAt: IsoDateTime,
});
export type Attachment = z.infer<typeof Attachment>;

export const AddAttachmentInput = z.object({ fileId: FileId });
export type AddAttachmentInput = z.input<typeof AddAttachmentInput>;

export const ListAttachmentsOutput = z.object({ items: z.array(Attachment) });
export type ListAttachmentsOutput = z.infer<typeof ListAttachmentsOutput>;

export const AddAttachmentResponse = Attachment;
export type AddAttachmentResponse = Attachment;

export const RemoveAttachmentResponse = z.object({ id: AttachmentId });
export type RemoveAttachmentResponse = z.infer<typeof RemoveAttachmentResponse>;

export const DiscardFileResponse = z.object({ id: FileId });
export type DiscardFileResponse = z.infer<typeof DiscardFileResponse>;
