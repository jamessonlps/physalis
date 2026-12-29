import {
  BackupError,
  encryptStream,
  isObjectCopyName,
  objectCopyName,
  parseBackupFileName,
  parseBackupManifestJson,
  selectUnreferencedObjectCopies,
  type BackupDestination,
} from '@physalis/backup';
import type { BackupObjectEntry } from '@physalis/contracts';
import type { BackupSnapshotFile, ObjectStorage } from '@physalis/core';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { planObjectCopies } from '../objects/plan.ts';
import { guardObjectBody } from '../objects/verify.ts';
import type { RunDetails } from '../outcome.ts';
import { settle } from '../settle.ts';
import { storageUnavailable } from './object-restore.ts';

export interface ObjectCopyResult {
  readonly entries: readonly BackupObjectEntry[];
  readonly counts: ObjectCopyCounts;
  readonly details: RunDetails;
}

export interface ObjectCopyCounts {
  readonly total: number;
  readonly copied: number;
  readonly reused: number;
  readonly missing: number;
  readonly copiedBytes: number;
}

async function copyObject(
  storage: ObjectStorage,
  destination: BackupDestination,
  input: { readonly file: BackupSnapshotFile; readonly runDir: string; readonly masterKey: Parameters<typeof encryptStream>[0] },
): Promise<'copied' | 'missing'> {
  const { file, runDir, masterKey } = input;
  const size = await storageUnavailable(storage.head(file.key));
  if (size === null) return 'missing';
  if (size !== file.sizeBytes) throw new BackupError('checksum_mismatch');
  const stored = await storageUnavailable(storage.get(file.key));
  const name = objectCopyName(file.key);
  const encryptedPath = join(runDir, name);
  try {
    await encryptStream(masterKey, guardObjectBody(stored.body, file), encryptedPath);
    await destination.put(name, encryptedPath);
  } finally {
    await rm(encryptedPath, { force: true });
  }
  return 'copied';
}

export async function copyObjects(input: {
  readonly storage: ObjectStorage | undefined;
  readonly destination: BackupDestination;
  readonly files: readonly BackupSnapshotFile[];
  readonly masterKey: Parameters<typeof encryptStream>[0];
  readonly runDir: string;
  readonly signal: AbortSignal;
}): Promise<ObjectCopyResult> {
  const { storage, destination, files, signal } = input;
  if (files.length === 0) return resultOf([], { total: 0, copied: 0, reused: 0, missing: 0, copiedBytes: 0 });
  if (storage === undefined) throw new BackupError('objects_storage_unavailable');
  const plan = planObjectCopies(files, await destination.list());
  const present = new Map<string, BackupObjectEntry>(plan.reuse.map((file) => [file.key, { key: file.key, sizeBytes: file.sizeBytes }]));
  let copied = 0;
  let missing = 0;
  let copiedBytes = 0;
  for (const file of plan.copy) {
    signal.throwIfAborted();
    const result = await copyObject(storage, destination, { file, runDir: input.runDir, masterKey: input.masterKey });
    if (result === 'missing') {
      missing += 1;
      continue;
    }
    copied += 1;
    copiedBytes += file.sizeBytes;
    present.set(file.key, { key: file.key, sizeBytes: file.sizeBytes });
  }
  const entries = [...present.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
  return resultOf(entries, { total: files.length, copied, reused: plan.reuse.length, missing, copiedBytes });
}

function resultOf(entries: readonly BackupObjectEntry[], counts: ObjectCopyCounts): ObjectCopyResult {
  return {
    entries,
    counts,
    details: {
      objects_total: counts.total,
      objects_copied: counts.copied,
      objects_reused: counts.reused,
      objects_missing: counts.missing,
      objects_copied_bytes: counts.copiedBytes,
    },
  };
}

function manifestNamesOf(names: readonly string[]): string[] {
  return names.filter((name) => name.endsWith('.json') && parseBackupFileName(`${name.slice(0, -'.json'.length)}.phsbk`) !== undefined);
}

export async function applyObjectRetention(destination: BackupDestination, runDir: string): Promise<RunDetails> {
  const retention = await settle(async () => {
    const names = (await destination.list()).map((object) => object.name);
    const referenced = new Set<string>();
    for (const manifestName of manifestNamesOf(names)) {
      const path = join(runDir, manifestName);
      await destination.get(manifestName, path);
      const manifest = parseBackupManifestJson(await readFile(path, 'utf8'));
      await rm(path, { force: true });
      for (const object of manifest.objects ?? []) referenced.add(object.key);
    }
    const doomed = selectUnreferencedObjectCopies(names.filter(isObjectCopyName), referenced);
    for (const name of doomed) await destination.delete(name);
    return doomed.length;
  });
  return retention.ok ? { objects_deleted: retention.value } : { objects_retention_error: retention.errorCode };
}
