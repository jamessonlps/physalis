import { BackupError, FolderDestination, S3Destination, type BackupDestination } from '@physalis/backup';
import { installQueueSchema, isEmptyDatabase } from '@physalis/core';
import { databaseNameOf, recreateEmptyDatabase } from '@physalis/core/ops-restore';
import { ATTRIBUTES, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { RecoverSource } from '../config.ts';
import type { RecoverDatabaseState, RecoverOutcome } from '../recover/command.ts';
import { recoverDetails, type RestoredDatabase } from '../restore/details.ts';
import { settle } from '../settle.ts';
import type { OpsBaseContext } from './context.ts';
import { OBJECT_PUT_RETRY_DELAYS_MS, restoreObjects, type RestoredObjects } from './object-restore.ts';
import { chooseBackup, decryptBackup, fetchBackup, restoreAndMigrate, type FetchedBackup } from './restore-steps.ts';
import { OPS_SPAN } from './run-backup.ts';
import { ensureWorkDir, RUN_DIR_PREFIX } from './work-dir.ts';

export function openRecoverSource(source: RecoverSource): BackupDestination {
  return source.kind === 'folder' ? new FolderDestination(source.folder) : new S3Destination(source.s3);
}

interface Recovered {
  readonly fetched: FetchedBackup;
  readonly restored: RestoredDatabase;
  readonly objects: RestoredObjects;
}

interface Progress {
  restoreStarted: boolean;
}

async function executeRecover(
  ctx: OpsBaseContext,
  input: { readonly destination: BackupDestination; readonly fileName: string | null; readonly signal: AbortSignal; readonly putRetryDelaysMs: readonly number[] },
  progress: Progress,
): Promise<Recovered> {
  if (!(await isEmptyDatabase(ctx.databaseUrl))) throw new BackupError('database_not_empty');
  await ensureWorkDir(ctx.workDir);
  const runDir = await mkdtemp(join(ctx.workDir, RUN_DIR_PREFIX));
  try {
    const fetched = await fetchBackup(input.destination, await chooseBackup(input.destination, input.fileName), runDir);
    const entries = fetched.manifest.objects ?? [];
    if (entries.length > 0 && ctx.storage === undefined) throw new BackupError('objects_storage_unavailable');
    const dumpPath = await decryptBackup(ctx, fetched, runDir);
    input.signal.throwIfAborted();
    progress.restoreStarted = true;
    const restored = await restoreAndMigrate(ctx, { dumpPath, database: databaseNameOf(ctx.databaseUrl), databaseUrl: ctx.databaseUrl, manifest: fetched.manifest, signal: input.signal });
    await installQueueSchema(ctx.databaseUrl, undefined, ctx.log);
    const objects = await restoreObjects(ctx, { destination: input.destination, entries, databaseUrl: ctx.databaseUrl, runDir, putRetryDelaysMs: input.putRetryDelaysMs, storage: ctx.storage });
    ctx.log.info({ discarded_runs: await ctx.ops.discardRunningRuns() }, 'runs in progress discarded');
    return { fetched, restored, objects };
  } finally {
    await rm(runDir, { recursive: true, force: true });
  }
}

async function recreateAfterFailure(ctx: OpsBaseContext): Promise<RecoverDatabaseState> {
  const recreated = await settle(() => recreateEmptyDatabase(ctx.databaseUrl));
  return recreated.ok && recreated.value ? 'recreated' : 'left_with_tables';
}

export async function runRecover(
  ctx: OpsBaseContext,
  input: { readonly source: RecoverSource; readonly fileName: string | null; readonly signal: AbortSignal; readonly putRetryDelaysMs?: readonly number[] },
): Promise<RecoverOutcome> {
  const destinationKind = input.source.kind;
  return withSpan(SPAN_NAMES.backupRestore, { ...OPS_SPAN, [ATTRIBUTES.backupTrigger]: 'manual', [ATTRIBUTES.backupDestinationKind]: destinationKind }, async (span) => {
    const progress: Progress = { restoreStarted: false };
    const locked = await ctx.ops.withBackupLock(async (): Promise<RecoverOutcome> => {
      const startedAt = ctx.clock.now();
      const settled = await settle(() => executeRecover(ctx, { destination: openRecoverSource(input.source), fileName: input.fileName, signal: input.signal, putRetryDelaysMs: input.putRetryDelaysMs ?? OBJECT_PUT_RETRY_DELAYS_MS }, progress));
      if (!settled.ok) return { status: 'failed', errorCode: settled.errorCode, database: 'untouched' };
      const { fetched, restored, objects } = settled.value;
      const finishedAt = ctx.clock.now();
      const run = await ctx.ops.startBackupRun({ operation: 'restore', trigger: 'manual', destinationKind }, startedAt);
      await ctx.ops.finishBackupRun(
        run.id,
        { ok: true, fileName: fetched.fileName, sizeBytes: fetched.sizeBytes, sha256: fetched.sha256, details: recoverDetails(restored, finishedAt.getTime() - startedAt.getTime(), objects) },
        finishedAt,
      );
      return { status: 'ok', fileName: fetched.fileName, migrationsApplied: restored.migrationsApplied, objectsRestored: objects.restored, objectsMissing: objects.missing };
    });
    let outcome: RecoverOutcome = locked.status === 'busy' ? { status: 'busy' } : locked.value;
    if (outcome.status === 'failed' && progress.restoreStarted) outcome = { ...outcome, database: await recreateAfterFailure(ctx) };
    span.setAttribute(ATTRIBUTES.backupStatus, outcome.status);
    if (outcome.status === 'failed') {
      span.setAttribute(ATTRIBUTES.backupErrorCode, outcome.errorCode);
      ctx.log.error({ [ATTRIBUTES.backupOperation]: 'restore', [ATTRIBUTES.backupErrorCode]: outcome.errorCode, database_state: outcome.database }, 'recovery failed');
    } else {
      ctx.log.info({ [ATTRIBUTES.backupOperation]: 'restore', [ATTRIBUTES.backupStatus]: outcome.status, ...(outcome.status === 'ok' ? { objects_restored: outcome.objectsRestored, objects_missing: outcome.objectsMissing } : {}) }, 'recovery finished');
    }
    return outcome;
  });
}
