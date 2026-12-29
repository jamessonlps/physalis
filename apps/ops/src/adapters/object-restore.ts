import { BackupError, decryptFile, ENCRYPTED_OVERHEAD_BYTES, objectCopyName, sha256File, type BackupDestination } from '@physalis/backup';
import type { BackupObjectEntry } from '@physalis/contracts';
import { readFileDigests, type FileDigest } from '@physalis/core/ops-restore';
import type { ObjectStorage } from '@physalis/core';
import { openAsBlob } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { deterministicSample } from '../restore/sample.ts';
import type { OpsBaseContext } from './context.ts';

export async function openObjectCopy(
  ctx: OpsBaseContext,
  input: { readonly destination: BackupDestination; readonly key: string; readonly digests: ReadonlyMap<string, FileDigest>; readonly runDir: string },
): Promise<string> {
  const expected = input.digests.get(input.key);
  if (expected === undefined) throw new BackupError('invalid_manifest', 'the index cites an attachment that the restored database does not have');
  const name = objectCopyName(input.key);
  const encryptedPath = join(input.runDir, name);
  const plainPath = join(input.runDir, `${name}.plain`);
  try {
    await input.destination.get(name, encryptedPath);
    const { sizeBytes } = await decryptFile(ctx.masterKey, encryptedPath, plainPath);
    if (sizeBytes !== expected.sizeBytes || (await sha256File(plainPath)) !== expected.sha256) throw new BackupError('checksum_mismatch');
    return plainPath;
  } catch (error) {
    await rm(plainPath, { force: true });
    throw error;
  } finally {
    await rm(encryptedPath, { force: true });
  }
}

export async function verifyObjectCopies(
  ctx: OpsBaseContext,
  input: {
    readonly destination: BackupDestination;
    readonly entries: readonly BackupObjectEntry[];
    readonly databaseUrl: string;
    readonly runDir: string;
    readonly sampleSize: number;
  },
): Promise<number> {
  if (input.entries.length === 0) return 0;
  const listed = new Map((await input.destination.list()).map((object) => [object.name, object.sizeBytes]));
  for (const entry of input.entries) {
    const size = listed.get(objectCopyName(entry.key));
    if (size === undefined) throw new BackupError('backup_not_found');
    if (size !== entry.sizeBytes + ENCRYPTED_OVERHEAD_BYTES) throw new BackupError('tampered_file');
  }
  const digests = await readFileDigests(input.databaseUrl);
  const sample = deterministicSample(input.entries, input.sampleSize);
  for (const entry of sample) {
    await rm(await openObjectCopy(ctx, { destination: input.destination, key: entry.key, digests, runDir: input.runDir }), { force: true });
  }
  return sample.length;
}

export const OBJECT_PUT_RETRY_DELAYS_MS: readonly number[] = [1000, 3000];

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function storageUnavailable<T>(work: Promise<T>): Promise<T> {
  return work.catch(() => {
    throw new BackupError('objects_storage_unavailable');
  });
}

async function putWithRetries(storage: ObjectStorage, input: { readonly key: string; readonly path: string; readonly sizeBytes: number; readonly delaysMs: readonly number[] }): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await storage.put(input.key, (await openAsBlob(input.path)).stream(), input.sizeBytes);
      return;
    } catch {
      const delay = input.delaysMs[attempt];
      if (delay === undefined) throw new BackupError('objects_storage_unavailable');
      await pause(delay);
    }
  }
}

export interface RestoredObjects {
  readonly restored: number;
  readonly missing: number;
}

export async function restoreObjects(
  ctx: OpsBaseContext,
  input: {
    readonly destination: BackupDestination;
    readonly entries: readonly BackupObjectEntry[];
    readonly databaseUrl: string;
    readonly runDir: string;
    readonly putRetryDelaysMs: readonly number[];
    readonly storage: ObjectStorage | undefined;
  },
): Promise<RestoredObjects> {
  const digests = await readFileDigests(input.databaseUrl);
  const indexed = new Set(input.entries.map((entry) => entry.key));
  const missing = [...digests.keys()].filter((key) => !indexed.has(key)).length;
  const { storage } = input;
  if (storage === undefined || input.entries.length === 0) return { restored: 0, missing };
  for (const entry of input.entries) {
    if ((await storageUnavailable(storage.head(entry.key))) === entry.sizeBytes) continue;
    const path = await openObjectCopy(ctx, { destination: input.destination, key: entry.key, digests, runDir: input.runDir });
    try {
      await putWithRetries(storage, { key: entry.key, path, sizeBytes: entry.sizeBytes, delaysMs: input.putRetryDelaysMs });
    } finally {
      await rm(path, { force: true });
    }
  }
  return { restored: input.entries.length, missing };
}
