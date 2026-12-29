import { BackupError, decryptFile, parseBackupManifestJson, type BackupDestination, type BackupFileName } from '@physalis/backup';
import type { BackupManifest } from '@physalis/contracts';
import { listPendingMigrations, migrateDatabase, readTableCounts } from '@physalis/core';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { countsMatch, totalRows } from '../restore/counts.ts';
import type { RestoredDatabase } from '../restore/details.ts';
import { assertManifestDescribes } from '../restore/manifest-check.ts';
import { latestCompleteBackup, requestedBackup } from '../restore/pick-backup.ts';
import type { OpsBaseContext } from './context.ts';

export interface FetchedBackup {
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly manifest: BackupManifest;
  readonly encryptedPath: string;
}

export async function chooseBackup(destination: BackupDestination, fileName: string | null): Promise<BackupFileName> {
  const names = (await destination.list()).map((object) => object.name);
  const chosen = fileName === null ? latestCompleteBackup(names) : requestedBackup(names, fileName);
  if (chosen === null) throw new BackupError('no_backup_found');
  return chosen;
}

export async function fetchBackup(destination: BackupDestination, chosen: BackupFileName, runDir: string): Promise<FetchedBackup> {
  const manifestPath = join(runDir, chosen.manifestName);
  await destination.get(chosen.manifestName, manifestPath);
  const manifest = parseBackupManifestJson(await readFile(manifestPath, 'utf8'));
  const encryptedPath = join(runDir, chosen.fileName);
  const read = await destination.get(chosen.fileName, encryptedPath, { expectedSha256: manifest.sha256 });
  assertManifestDescribes(manifest, chosen.fileName, read);
  return { fileName: chosen.fileName, sizeBytes: read.sizeBytes, sha256: read.sha256, manifest, encryptedPath };
}

export async function decryptBackup(ctx: OpsBaseContext, fetched: FetchedBackup, runDir: string): Promise<string> {
  const dumpPath = join(runDir, 'restore.dump');
  await decryptFile(ctx.masterKey, fetched.encryptedPath, dumpPath);
  await rm(fetched.encryptedPath, { force: true });
  return dumpPath;
}

export async function restoreAndMigrate(
  ctx: OpsBaseContext,
  input: { readonly dumpPath: string; readonly database: string; readonly databaseUrl: string; readonly manifest: BackupManifest; readonly signal: AbortSignal },
): Promise<RestoredDatabase> {
  await ctx.toolsFor(input.database).restore({ inputPath: input.dumpPath, signal: input.signal });
  await rm(input.dumpPath, { force: true });
  const counts = await readTableCounts(input.databaseUrl, input.signal);
  if (!countsMatch(input.manifest.counts, counts)) throw new BackupError('count_mismatch');
  input.signal.throwIfAborted();
  const pending = await listPendingMigrations(input.databaseUrl, ctx.migrationsFolder);
  await migrateDatabase(input.databaseUrl, ctx.migrationsFolder);
  return { tables: Object.keys(counts).length, rows: totalRows(counts), migrationsApplied: pending.length };
}
