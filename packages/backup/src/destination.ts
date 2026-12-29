import { randomBytes } from 'node:crypto';
import type { BackupErrorCode } from '@physalis/contracts';
import type { WrittenFile } from './chunks.ts';
import { BackupError } from './errors.ts';

export interface DestinationObject {
  name: string;
  sizeBytes: number;
}

export type TransferredFile = WrittenFile;

export interface GetOptions {
  expectedSha256?: string;
}

export type DestinationCheck = { ok: true } | { ok: false; code: BackupErrorCode };

export interface BackupDestination {
  put(name: string, localPath: string): Promise<TransferredFile>;
  get(name: string, localOutputPath: string, options?: GetOptions): Promise<TransferredFile>;
  list(): Promise<DestinationObject[]>;
  delete(name: string): Promise<void>;
  check(): Promise<DestinationCheck>;
}

const OBJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;

export function assertObjectName(name: string): void {
  if (!OBJECT_NAME.test(name) || name.endsWith('.partial')) throw new RangeError('invalid file name for the destination');
}

export function probeName(): string {
  return `physalis-check-${randomBytes(6).toString('hex')}.probe`;
}

export function checkFailure(error: unknown): DestinationCheck {
  if (error instanceof BackupError) return { ok: false, code: error.code };
  throw error;
}
