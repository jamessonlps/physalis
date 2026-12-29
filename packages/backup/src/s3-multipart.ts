import type { BackupErrorCode } from '@physalis/contracts';
import { classifyS3Failure, decodeXmlText, parseS3ErrorCode } from './s3-protocol.ts';

const MIB = 1024 * 1024;

export const MIN_PART_BYTES = 5 * MIB;
export const MAX_PART_BYTES = 5 * 1024 * MIB;

export const MAX_PARTS = 10_000;

export const DEFAULT_MULTIPART_THRESHOLD_BYTES = 256 * MIB;
export const DEFAULT_MULTIPART_PART_BYTES = 64 * MIB;

export interface MultipartOptions {
  readonly multipartThresholdBytes?: number;
  readonly multipartPartBytes?: number;
}

export interface ResolvedMultipartOptions {
  readonly thresholdBytes: number;
  readonly partBytes: number;
}

export function resolveMultipartOptions(options: MultipartOptions): ResolvedMultipartOptions {
  const partBytes = options.multipartPartBytes ?? DEFAULT_MULTIPART_PART_BYTES;
  if (!Number.isSafeInteger(partBytes) || partBytes < MIN_PART_BYTES || partBytes > MAX_PART_BYTES) {
    throw new RangeError('multipartPartBytes is invalid: from 5 MiB to 5 GiB');
  }
  const thresholdBytes = options.multipartThresholdBytes ?? Math.max(DEFAULT_MULTIPART_THRESHOLD_BYTES, partBytes);
  if (!Number.isSafeInteger(thresholdBytes) || thresholdBytes < partBytes) {
    throw new RangeError('multipartThresholdBytes is invalid: an integer greater than or equal to multipartPartBytes');
  }
  return { thresholdBytes, partBytes };
}

export interface PartPlan {
  readonly number: number;
  readonly start: number;
  readonly end: number;
}

export function planParts(sizeBytes: number, partBytes: number): { readonly partBytes: number; readonly parts: readonly PartPlan[] } {
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) throw new RangeError('sizeBytes is invalid');
  const size = Math.max(partBytes, Math.ceil(sizeBytes / MAX_PARTS));
  if (size > MAX_PART_BYTES) throw new RangeError('sizeBytes is too large for S3 multipart');
  const parts: PartPlan[] = [];
  for (let start = 0, number = 1; start < sizeBytes; start += size, number += 1) {
    parts.push({ number, start, end: Math.min(start + size, sizeBytes) - 1 });
  }
  return { partBytes: size, parts };
}

export function usesMultipart(sizeBytes: number, thresholdBytes: number): boolean {
  return sizeBytes > thresholdBytes;
}

export function parseUploadId(xml: string): string | undefined {
  const open = '<UploadId>';
  const start = xml.indexOf(open);
  if (!xml.includes('<InitiateMultipartUploadResult') || start < 0) return undefined;
  const end = xml.indexOf('</UploadId>', start + open.length);
  if (end < 0) return undefined;
  const id = decodeXmlText(xml.slice(start + open.length, end));
  return id === '' ? undefined : id;
}

export interface UploadedPart {
  readonly number: number;
  readonly etag: string;
}

function escapeXml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

export function completeMultipartBody(parts: readonly UploadedPart[]): string {
  const items = [...parts]
    .sort((a, b) => a.number - b.number)
    .map((part) => `<Part><PartNumber>${String(part.number)}</PartNumber><ETag>${escapeXml(part.etag)}</ETag></Part>`);
  return `<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUpload>${items.join('')}</CompleteMultipartUpload>`;
}

export function completeMultipartFailure(xml: string): BackupErrorCode | undefined {
  if (xml.includes('<Error>')) return classifyS3Failure({ kind: 'response', status: 200, code: parseS3ErrorCode(xml) });
  return xml.includes('<CompleteMultipartUploadResult') ? undefined : 'unexpected_response';
}
