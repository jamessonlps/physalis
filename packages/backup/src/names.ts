import { createHash, randomBytes } from 'node:crypto';
import { BACKUP_FILE_EXTENSION, BACKUP_FILE_NAME_PATTERN, BACKUP_MANIFEST_EXTENSION, BackupKind } from '@physalis/contracts';

export interface BackupFileName {
  fileName: string;
  kind: BackupKind;
  createdAt: Date;
  suffix: string;
  manifestName: string;
}

const NAME_PREFIX = 'physalis-';
const STAMP_LENGTH = 16;
const SUFFIX_LENGTH = 4;

function stampOf(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');
}

function dateOf(stamp: string): Date | undefined {
  const iso = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) || stampOf(date) !== stamp ? undefined : date;
}

export function manifestNameOf(fileName: string): string {
  return `${fileName.slice(0, -BACKUP_FILE_EXTENSION.length)}${BACKUP_MANIFEST_EXTENSION}`;
}

export function parseBackupFileName(fileName: string): BackupFileName | undefined {
  if (!BACKUP_FILE_NAME_PATTERN.test(fileName)) return undefined;
  const base = fileName.slice(NAME_PREFIX.length, -BACKUP_FILE_EXTENSION.length);
  const stamp = base.slice(-SUFFIX_LENGTH - 1 - STAMP_LENGTH, -SUFFIX_LENGTH - 1);
  const createdAt = dateOf(stamp);
  if (createdAt === undefined) return undefined;
  return {
    fileName,
    kind: BackupKind.parse(base.slice(0, -SUFFIX_LENGTH - 1 - STAMP_LENGTH - 1)),
    createdAt,
    suffix: base.slice(-SUFFIX_LENGTH),
    manifestName: manifestNameOf(fileName),
  };
}

export function backupFileName(kind: BackupKind, createdAt: Date, suffix: string = randomBytes(2).toString('hex')): string {
  const name = `${NAME_PREFIX}${kind}-${stampOf(createdAt)}-${suffix}${BACKUP_FILE_EXTENSION}`;
  if (parseBackupFileName(name) === undefined) throw new RangeError('suffix or date outside the backup file name pattern');
  return name;
}

export const OBJECT_COPY_EXTENSION = '.phsobj';
export const OBJECT_COPY_NAME_PATTERN = /^physalis-object-[0-9a-f]{64}\.phsobj$/;

export function objectCopyName(key: string): string {
  return `physalis-object-${createHash('sha256').update(key, 'utf8').digest('hex')}${OBJECT_COPY_EXTENSION}`;
}

export function isObjectCopyName(name: string): boolean {
  return OBJECT_COPY_NAME_PATTERN.test(name);
}
