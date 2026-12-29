import { createHash } from 'node:crypto';
import { AddAttachmentInput, AttachmentId, ATTACHMENT_MAX_BYTES, FileId, FileName, validation, type ValidationIssue } from '@physalis/contracts';
import { z } from 'zod';
import { DomainFailure, issuesFromZod, parseOrFail, StorageFailure } from '../../../shared/domain/index.ts';

export { ADD_ATTACHMENT_OPERATION, REMOVE_ATTACHMENT_OPERATION } from '@physalis/contracts';

export function storageKeyOf(workspaceId: string, fileId: string): string {
  return `${workspaceId}/${fileId}`;
}

export const OCTET_STREAM = 'application/octet-stream';

export const FILE_PEEK_BYTES = 16;

const DECLARED_TYPES: ReadonlySet<string> = new Set([
  'image/svg+xml',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  'application/zip',
  'application/gzip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

const INLINE_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf']);

function startsWith(head: Uint8Array, bytes: readonly number[], offset = 0): boolean {
  return head.length >= offset + bytes.length && bytes.every((byte, index) => head[offset + index] === byte);
}

function ascii(text: string): number[] {
  return Array.from(Buffer.from(text, 'ascii'));
}

function signatureType(head: Uint8Array): string | null {
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(head, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(head, ascii('GIF87a')) || startsWith(head, ascii('GIF89a'))) return 'image/gif';
  if (startsWith(head, ascii('RIFF')) && startsWith(head, ascii('WEBP'), 8)) return 'image/webp';
  if (startsWith(head, ascii('%PDF-'))) return 'application/pdf';
  return null;
}

function declaredBase(declared: string | null): string | null {
  if (declared === null) return null;
  const semicolon = declared.indexOf(';');
  const base = (semicolon === -1 ? declared : declared.slice(0, semicolon)).trim().toLowerCase();
  return base === '' ? null : base;
}

export function detectFileType(head: Uint8Array, declared: string | null): string {
  const detected = signatureType(head);
  if (detected !== null) return detected;
  const base = declaredBase(declared);
  return base !== null && DECLARED_TYPES.has(base) ? base : OCTET_STREAM;
}

const TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

export function typeFromFileName(name: string): string | null {
  const dot = name.lastIndexOf('.');
  if (dot === -1) return null;
  return TYPE_BY_EXTENSION[name.slice(dot).toLowerCase()] ?? null;
}

const GENERIC_DECLARED_TYPES: ReadonlySet<string> = new Set([OCTET_STREAM, 'application/x-www-form-urlencoded']);

export function uploadDeclaredType(header: string | null, declaredAhead: string | null, name: string): string | null {
  const fromHeader = declaredBase(header);
  if (fromHeader !== null && !GENERIC_DECLARED_TYPES.has(fromHeader)) return header;
  const ahead = declaredBase(declaredAhead);
  if (ahead !== null && !GENERIC_DECLARED_TYPES.has(ahead)) return declaredAhead;
  return typeFromFileName(name);
}

export function isInlineType(mimeType: string): boolean {
  return INLINE_TYPES.has(mimeType);
}

function asciiFallback(name: string): string {
  const fallback = Array.from(name, (character) => (/^[\x20-\x7e]$/.test(character) && !'"\\/%'.includes(character) ? character : '_')).join('');
  return fallback.trim() === '' ? 'file' : fallback;
}

export function encodeExtendedValue(name: string): string {
  let encoded = '';
  for (const byte of Buffer.from(name, 'utf8')) {
    const character = String.fromCharCode(byte);
    encoded += /^[A-Za-z0-9!#$&+\-.^_`|~]$/.test(character) ? character : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return encoded;
}

export function contentDisposition(name: string, mimeType: string): string {
  return disposition(isInlineType(mimeType) ? 'inline' : 'attachment', name);
}

function disposition(kind: 'inline' | 'attachment', name: string): string {
  return `${kind}; filename="${asciiFallback(name)}"; filename*=UTF-8''${encodeExtendedValue(name)}`;
}

export function attachmentDisposition(name: string): string {
  return disposition('attachment', name);
}

export interface UploadFileInput {
  readonly name: string;
  readonly contentType: string | null;
  readonly contentLength: number | null;
  readonly body: ReadableStream<Uint8Array>;
}

export interface NormalizedUpload {
  readonly name: string;
  readonly contentLength: number;
}

export function normalizeUpload(input: Pick<UploadFileInput, 'name' | 'contentLength'>): NormalizedUpload {
  const issues: ValidationIssue[] = [];
  const name = FileName.safeParse(input.name);
  if (!name.success) issues.push(...issuesFromZod(name.error.issues, ['name']));
  const length = input.contentLength;
  if (length === null) {
    issues.push({ path: ['header', 'content-length'], code: 'required' });
  } else if (!Number.isSafeInteger(length) || length < 0) {
    issues.push({ path: ['header', 'content-length'], code: 'invalid' });
  } else if (length === 0) {
    issues.push({ path: ['body'], code: 'empty' });
  }
  if (issues.length > 0 || !name.success || length === null) throw new DomainFailure(validation(issues));
  if (length > ATTACHMENT_MAX_BYTES) throw new StorageFailure('too_large');
  return { name: name.data, contentLength: length };
}

export interface BodyDigest {
  readonly sizeBytes: number;
  readonly sha256: string;
}

export interface BodyGuard {
  readonly stream: TransformStream<Uint8Array, Uint8Array>;
  failure(): 'too_large' | 'length_mismatch' | null;
  digest(): BodyDigest;
}

export function createBodyGuard(options: { readonly declaredBytes: number; readonly maxBytes?: number }): BodyGuard {
  const limit = Math.min(options.declaredBytes, options.maxBytes ?? ATTACHMENT_MAX_BYTES);
  const hash = createHash('sha256');
  let size = 0;
  let failed: 'too_large' | 'length_mismatch' | null = null;
  let digest: BodyDigest | null = null;
  const stream = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > limit) {
        failed = 'too_large';
        controller.error(new StorageFailure('too_large'));
        return;
      }
      hash.update(chunk);
      controller.enqueue(chunk);
    },
    flush(controller) {
      if (size !== options.declaredBytes) {
        failed = 'length_mismatch';
        controller.error(new StorageFailure('length_mismatch'));
        return;
      }
      digest = { sizeBytes: size, sha256: hash.digest('hex') };
    },
  });
  return {
    stream,
    failure: () => failed,
    digest() {
      if (digest === null) throw new StorageFailure(failed ?? 'length_mismatch');
      return digest;
    },
  };
}

export interface PeekedBody {
  readonly head: Uint8Array;
  readonly body: ReadableStream<Uint8Array>;
  sourceFailed(): boolean;
}

export async function peekBody(source: ReadableStream<Uint8Array>, count: number): Promise<PeekedBody> {
  const reader = source.getReader();
  const read: Uint8Array[] = [];
  let length = 0;
  let ended = false;
  let failed = false;
  while (length < count && !ended) {
    const next = await reader.read();
    if (next.done) {
      ended = true;
    } else {
      read.push(next.value);
      length += next.value.byteLength;
    }
  }
  const head = new Uint8Array(Math.min(length, count));
  let offset = 0;
  for (const chunk of read) {
    const part = chunk.subarray(0, head.length - offset);
    head.set(part, offset);
    offset += part.length;
  }
  let index = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const replay = read[index];
      if (replay !== undefined) {
        index += 1;
        controller.enqueue(replay);
        return;
      }
      if (ended) {
        controller.close();
        return;
      }
      try {
        const next = await reader.read();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      } catch (error) {
        failed = true;
        controller.error(error);
      }
    },
    async cancel(reason) {
      await reader.cancel(reason);
    },
  });
  return { head, body, sourceFailed: () => failed };
}

export type NormalizedAddAttachment = { readonly ownerId: string; readonly fileId: FileId };
export type NormalizedRemoveAttachment = { readonly ownerId: string; readonly attachmentId: AttachmentId };
export type NormalizedFileId = { readonly fileId: FileId };

export function parseOwnerId(value: unknown): string {
  return parseOrFail(z.uuid(), value, ['ownerId']);
}

export function normalizeAddAttachment(ownerId: unknown, input: unknown): NormalizedAddAttachment {
  return { ownerId: parseOwnerId(ownerId), fileId: parseOrFail(AddAttachmentInput, input).fileId };
}

export function normalizeRemoveAttachment(ownerId: unknown, attachmentId: unknown): NormalizedRemoveAttachment {
  return { ownerId: parseOwnerId(ownerId), attachmentId: parseOrFail(AttachmentId, attachmentId, ['attachmentId']) };
}

export function normalizeFileId(value: unknown): NormalizedFileId {
  return { fileId: parseOrFail(FileId, value, ['fileId']) };
}
