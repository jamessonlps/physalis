import {
  BackupError,
  backupFileName,
  encryptStream,
  manifestNameOf,
  parseBackupManifest,
  selectBackupsToDelete,
  serializeBackupManifest,
  type BackupDestination,
} from '@physalis/backup';
import type { BackupKind, BackupTrigger } from '@physalis/contracts';
import type { BackupDestinationForOps } from '@physalis/core';
import { ATTRIBUTES, NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { kindOfTrigger } from '../backup-kind.ts';
import { recordBackupRun } from '../metrics.ts';
import type { BackupArtifacts, BackupRunOutcome, RunDetails } from '../outcome.ts';
import { errorCodeOf } from '../errors.ts';
import { assertSameMajorVersion } from '../pg-version.ts';
import { finishInputOf, outcomeOf, settle } from '../settle.ts';
import { keyIdOf, type OpsContext } from './context.ts';
import { applyObjectRetention, copyObjects } from './object-copies.ts';
import { ensureWorkDir, RUN_DIR_PREFIX } from './work-dir.ts';

export const OPS_SPAN = { workspace_id: 'none', session_id: NO_SESSION, feature: 'backup' } as const;

async function applyRetention(destination: BackupDestination): Promise<RunDetails> {
  const retention = await settle(async () => {
    const doomed = selectBackupsToDelete((await destination.list()).map((object) => object.name));
    for (const name of doomed) await destination.delete(name);
    return doomed.length / 2;
  });
  return retention.ok ? { retention_deleted: retention.value } : { retention_error: retention.errorCode };
}

function sum(values: Iterable<number>): number {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

export async function executeBackup(
  ctx: OpsContext,
  input: { readonly kind: BackupKind; readonly destination: () => BackupDestination; readonly signal: AbortSignal },
): Promise<BackupArtifacts> {
  const { signal } = input;
  await ensureWorkDir(ctx.workDir);
  const runDir = await mkdtemp(join(ctx.workDir, RUN_DIR_PREFIX));
  try {
    const destination = input.destination();
    const createdAt = ctx.clock.now();
    const fileName = backupFileName(input.kind, createdAt);
    const encryptedPath = join(runDir, fileName);
    const pgDumpVersion = await ctx.tools.dumpVersion(signal);

    const { snapshot, encrypted } = await ctx.ops.withBackupSnapshot(async (snapshot) => {
      assertSameMajorVersion(pgDumpVersion, snapshot.serverVersionNum);
      const encrypted = await encryptStream(ctx.masterKey, ctx.tools.dump({ snapshot: snapshot.snapshotId, signal }), encryptedPath);
      return { snapshot, encrypted };
    }, { signal });
    signal.throwIfAborted();

    const objects = await copyObjects({ storage: ctx.storage, destination, files: snapshot.files, masterKey: ctx.masterKey, runDir, signal });
    ctx.log.info(
      { objects_total: objects.counts.total, objects_copied: objects.counts.copied, objects_reused: objects.counts.reused, objects_missing: objects.counts.missing },
      'backup attachments copied',
    );
    signal.throwIfAborted();

    const manifest = parseBackupManifest({
      formatVersion: 1,
      kind: input.kind,
      createdAt: createdAt.toISOString(),
      fileName,
      sizeBytes: encrypted.sizeBytes,
      sha256: encrypted.sha256,
      keyId: encrypted.keyId,
      postgres: { serverVersion: snapshot.serverVersion, pgDumpVersion },
      lastMigration: snapshot.lastMigration,
      counts: snapshot.counts,
      objects: objects.entries,
    });
    const manifestName = manifestNameOf(fileName);
    const manifestPath = join(runDir, manifestName);
    await writeFile(manifestPath, serializeBackupManifest(manifest), { mode: 0o600 });
    await destination.put(fileName, encryptedPath);
    await destination.put(manifestName, manifestPath);

    return {
      fileName,
      sizeBytes: encrypted.sizeBytes,
      sha256: encrypted.sha256,
      details: {
        tables: Object.keys(snapshot.counts).length,
        rows: sum(Object.values(snapshot.counts)),
        ...objects.details,
        ...(await applyRetention(destination)),
        ...(await applyObjectRetention(destination, runDir)),
      },
    };
  } finally {
    await rm(runDir, { recursive: true, force: true });
  }
}

async function assertKeyIsPublished(ctx: OpsContext): Promise<void> {
  const { publishedKeyId } = await ctx.ops.readKeyStateForOps();
  if (publishedKeyId !== null && publishedKeyId !== keyIdOf(ctx.masterKey)) throw new BackupError('wrong_key');
}

function logOutcome(ctx: OpsContext, trigger: BackupTrigger, outcome: BackupRunOutcome): void {
  const fields = { [ATTRIBUTES.backupTrigger]: trigger, [ATTRIBUTES.backupStatus]: outcome.status };
  if (outcome.status === 'failed') ctx.log.error({ ...fields, [ATTRIBUTES.backupErrorCode]: outcome.errorCode }, 'backup failed');
  else if (outcome.status === 'ok') ctx.log.info({ ...fields, size_bytes: outcome.sizeBytes }, 'backup complete');
  else ctx.log.warn(fields, 'backup did not run: another backup holds the lock');
}

const FOLDER_ROOT: BackupDestinationForOps = { kind: 'folder', path: '' };

async function readDestination(ctx: OpsContext, trigger: BackupTrigger): Promise<BackupDestinationForOps> {
  if (trigger !== 'pre_migration') return ctx.ops.readBackupDestinationForOps();
  try {
    return await ctx.ops.readBackupDestinationForOps();
  } catch {
    ctx.log.warn({ [ATTRIBUTES.backupTrigger]: trigger }, 'destination unreadable before the migration: the backup goes to the root of the folder');
    return FOLDER_ROOT;
  }
}

export async function runBackup(ctx: OpsContext, input: { readonly trigger: BackupTrigger; readonly signal: AbortSignal }): Promise<BackupRunOutcome> {
  const { trigger, signal } = input;
  return withSpan(SPAN_NAMES.backupRun, { ...OPS_SPAN, [ATTRIBUTES.backupTrigger]: trigger }, async (span) => {
    const started = performance.now();
    const locked = await ctx.ops.withBackupLock(async () => {
      const settings = await readDestination(ctx, trigger);
      span.setAttribute(ATTRIBUTES.backupDestinationKind, settings.kind);
      const run = await ctx.ops.startBackupRun({ operation: 'backup', trigger, destinationKind: settings.kind }, ctx.clock.now());
      const settled = await settle(async () => {
        await assertKeyIsPublished(ctx);
        return executeBackup(ctx, { kind: kindOfTrigger(trigger), destination: () => ctx.openDestination(settings), signal });
      });
      await ctx.ops.finishBackupRun(run.id, finishInputOf(settled), ctx.clock.now());
      return outcomeOf(settled);
    }).catch((error: unknown) => {
      recordBackupRun(trigger, { status: 'failed', errorCode: errorCodeOf(error) }, (performance.now() - started) / 1000, ctx.clock.now());
      throw error;
    });
    const outcome: BackupRunOutcome = locked.status === 'busy' ? { status: 'busy' } : locked.value;
    span.setAttribute(ATTRIBUTES.backupStatus, outcome.status);
    if (outcome.status === 'failed') span.setAttribute(ATTRIBUTES.backupErrorCode, outcome.errorCode);
    logOutcome(ctx, trigger, outcome);
    recordBackupRun(trigger, outcome, (performance.now() - started) / 1000, ctx.clock.now());
    return outcome;
  });
}
