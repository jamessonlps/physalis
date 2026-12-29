import { createHash, randomBytes } from 'node:crypto';
import {
  AgentAttachFileInput,
  AgentBeginUploadInput,
  AgentDetachFileInput,
  AgentUploadAttachmentInput,
  AttachmentId,
  MCP_UPLOAD_INLINE_MAX_BYTES,
  MCP_DOWNLOAD_TICKET_TTL_SECONDS,
  MCP_UPLOAD_TICKET_PATTERN,
  MCP_UPLOAD_TICKET_TTL_SECONDS,
  validation,
  type FileIdOrRef,
  type ItemIdOrRef,
} from '@physalis/contracts';
import { z } from 'zod';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { detectFileType, FILE_PEEK_BYTES, typeFromFileName, type UploadFileInput } from '../../files/domain/files.ts';

export interface AgentUploadAttachmentStreamInput extends UploadFileInput {
  readonly ref: string;
}

export interface AgentUploadByTicketInput {
  readonly contentType: string | null;
  readonly contentLength: number | null;
  readonly body: ReadableStream<Uint8Array>;
}

export const AGENT_ATTACH_FILE_OPERATION = 'attach_file';
export const AGENT_DETACH_FILE_OPERATION = 'detach_file';
export const AGENT_UPLOAD_ATTACHMENT_OPERATION = 'upload_attachment';

const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export type AttachmentTargetKind = 'task' | 'doc';

export function targetKindOfLocator(locator: string): AttachmentTargetKind | null {
  if (locator.startsWith('DOC-')) return 'doc';
  return locator.startsWith('TASK-') ? 'task' : null;
}

export type NormalizedAgentTarget = {
  readonly ref: ItemIdOrRef;
  readonly kind: AttachmentTargetKind | null;
};

export type NormalizedAgentAttachFile = NormalizedAgentTarget & {
  readonly fileRef: FileIdOrRef;
};

export function normalizeAgentAttachFileInput(value: unknown): NormalizedAgentAttachFile {
  const parsed = parseOrFail(AgentAttachFileInput, value);
  return { ref: parsed.ref, kind: targetKindOfLocator(parsed.ref), fileRef: parsed.fileRef };
}

export type NormalizedAgentDetachFile = NormalizedAgentTarget & {
  readonly attachmentId: AttachmentId;
};

export function normalizeAgentDetachFileInput(value: unknown): NormalizedAgentDetachFile {
  const parsed = parseOrFail(AgentDetachFileInput, value);
  return { ref: parsed.ref, kind: targetKindOfLocator(parsed.ref), attachmentId: parsed.attachmentId };
}

export interface NormalizedAgentBeginUpload extends NormalizedAgentTarget {
  readonly name: string;
  readonly contentType: string | null;
}

export function normalizeAgentBeginUploadInput(value: unknown): NormalizedAgentBeginUpload {
  const parsed = parseOrFail(AgentBeginUploadInput, value);
  const contentType = parsed.contentType?.trim() ?? '';
  return {
    ref: parsed.ref,
    kind: targetKindOfLocator(parsed.ref),
    name: parsed.name,
    contentType: contentType === '' ? null : contentType,
  };
}

const TEXT_TYPES: ReadonlySet<string> = new Set(['text/plain', 'text/markdown', 'text/csv', 'application/json', 'image/svg+xml']);

function inferredTextMimeType(name: string): string {
  const fromName = typeFromFileName(name);
  return fromName !== null && TEXT_TYPES.has(fromName) ? fromName : 'text/plain';
}

export function generateMcpTicket(): string {
  return randomBytes(32).toString('base64url');
}

export function isMcpTicket(value: string): boolean {
  return MCP_UPLOAD_TICKET_PATTERN.test(value);
}

export function hashMcpTicket(ticket: string): string {
  return createHash('sha256').update(ticket).digest('hex');
}

export function uploadTicketExpiresAt(now: Date): Date {
  return new Date(now.getTime() + MCP_UPLOAD_TICKET_TTL_SECONDS * 1000);
}

export function downloadTicketExpiresAt(now: Date): Date {
  return new Date(now.getTime() + MCP_DOWNLOAD_TICKET_TTL_SECONDS * 1000);
}

export interface NormalizedAgentUploadAttachment extends NormalizedAgentTarget {
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly bytes: Buffer;
}

export function normalizeAgentUploadAttachmentInput(value: unknown): NormalizedAgentUploadAttachment {
  const parsed = parseOrFail(AgentUploadAttachmentInput, value);
  let bytes: Buffer;
  let contentField: 'contentText' | 'contentBase64';
  if (parsed.contentText !== undefined) {
    contentField = 'contentText';
    bytes = Buffer.from(parsed.contentText, 'utf8');
  } else {
    contentField = 'contentBase64';
    const clean = z.string().parse(parsed.contentBase64).replace(/\s+/g, '');
    if (!BASE64_PATTERN.test(clean)) {
      throw validationFailure('contentBase64', 'invalid_base64');
    }
    bytes = Buffer.from(clean, 'base64');
    if (bytes.toString('base64') !== clean) {
      throw validationFailure('contentBase64', 'invalid_base64');
    }
  }
  if (bytes.byteLength === 0) {
    throw validationFailure(contentField, 'empty_file');
  }
  if (bytes.byteLength > MCP_UPLOAD_INLINE_MAX_BYTES) {
    throw validationFailure(contentField, 'file_too_large');
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const trimmedType = parsed.contentType?.trim() ?? '';
  const declaredType = trimmedType !== '' ? trimmedType : parsed.contentText !== undefined ? inferredTextMimeType(parsed.name) : null;
  const mimeType = detectFileType(bytes.subarray(0, FILE_PEEK_BYTES), declaredType);
  return {
    ref: parsed.ref,
    kind: targetKindOfLocator(parsed.ref),
    name: parsed.name,
    mimeType,
    sizeBytes: bytes.byteLength,
    sha256,
    bytes,
  };
}

function validationFailure(field: 'contentText' | 'contentBase64', code: string): DomainFailure {
  return new DomainFailure(validation([{ path: [field], code }]));
}
