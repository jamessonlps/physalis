import type { BackupDestination } from '@physalis/backup';
import type { BackupTrigger } from '@physalis/contracts';
import { createOperatorSession, createRestoreDatabase, databaseNameOf, dropRestoreDatabase, listRestoreDatabases, readRestoreDrillTargets } from '@physalis/core/ops-restore';
import { ATTRIBUTES, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { RunDetails } from '../outcome.ts';
import { newRestoreDatabaseName } from '../restore/database-name.ts';
import { restoreDrillDetails } from '../restore/details.ts';
import { MAX_OBJECTS_OPENED } from '../restore/sample.ts';
import { probeRestoredApi } from '../restore/probe.ts';
import { settle, type Settled } from '../settle.ts';
import type { RestoreDrillOutcome } from '../restore-drill/command.ts';
import { startTemporaryApi, type TemporaryApi } from './api-process.ts';
import type { OpsContext } from './context.ts';
import { verifyObjectCopies } from './object-restore.ts';
import { chooseBackup, decryptBackup, fetchBackup, restoreAndMigrate } from './restore-steps.ts';
import { OPS_SPAN } from './run-backup.ts';
import { ensureWorkDir, RUN_DIR_PREFIX } from './work-dir.ts';

const OPERATOR_SESSION_TTL_MINUTES = 15;

interface DrillArtifacts {
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly tasksOpened: number;
  readonly tasksTotal: number;
  readonly objectsOpened: number;
  readonly objectsTotal: number;
  readonly details: RunDetails;
}

async function dropOrphans(mainDatabaseUrl: string): Promise<number> {
  const orphans = await listRestoreDatabases(mainDatabaseUrl);
  for (const name of orphans) await dropRestoreDatabase(mainDatabaseUrl, name);
  return orphans.length;
}

async function executeRestoreDrill(ctx: OpsContext, input: { readonly destination: () => BackupDestination; readonly signal: AbortSignal }): Promise<DrillArtifacts> {
  const { signal } = input;
  const startedAt = ctx.clock.now();
  const mainDatabaseUrl = ctx.databaseUrl;
  const mainDatabase = databaseNameOf(mainDatabaseUrl);
  const name = newRestoreDatabaseName(mainDatabase);
  const orphansRemoved = await dropOrphans(mainDatabaseUrl);
  await ensureWorkDir(ctx.workDir);
  const runDir = await mkdtemp(join(ctx.workDir, RUN_DIR_PREFIX));
  let api: TemporaryApi | undefined;
  try {
    const destination = input.destination();
    const fetched = await fetchBackup(destination, await chooseBackup(destination, null), runDir);
    const dumpPath = await decryptBackup(ctx, fetched, runDir);
    signal.throwIfAborted();
    const databaseUrl = await createRestoreDatabase(mainDatabaseUrl, name);
    const restored = await restoreAndMigrate(ctx, { dumpPath, database: name, databaseUrl, manifest: fetched.manifest, signal });
    api = await startTemporaryApi({ apiDir: ctx.apiDir, databaseUrl, signal });
    const connection = { url: databaseUrl, mainDatabase };
    const targets = await readRestoreDrillTargets(connection);
    const tokens: string[] = [];
    for (const userId of targets.userIds) tokens.push((await createOperatorSession({ connection, userId, ttlMinutes: OPERATOR_SESSION_TTL_MINUTES, now: ctx.clock.now() })).token);
    const probe = await probeRestoredApi({ baseUrl: api.baseUrl, fetch: (url, init) => fetch(url, init), signal, newIdempotencyKey: () => randomUUID() }, { tokens, tasks: targets.tasks });
    const objects = fetched.manifest.objects ?? [];
    const objectsOpened = await verifyObjectCopies(ctx, { destination, entries: objects, databaseUrl, runDir, sampleSize: MAX_OBJECTS_OPENED });
    const durationMs = ctx.clock.now().getTime() - startedAt.getTime();
    return {
      fileName: fetched.fileName,
      sizeBytes: fetched.sizeBytes,
      sha256: fetched.sha256,
      tasksOpened: probe.tasksOpened,
      tasksTotal: probe.tasksTotal,
      objectsOpened,
      objectsTotal: objects.length,
      details: restoreDrillDetails({ orphansRemoved, restored, probe, objects: { inBackup: objects.length, opened: objectsOpened }, durationMs }),
    };
  } finally {
    await api?.stop();
    await dropRestoreDatabase(mainDatabaseUrl, name);
    await rm(runDir, { recursive: true, force: true });
  }
}

function outcomeOf(settled: Settled<DrillArtifacts>): RestoreDrillOutcome {
  if (!settled.ok) return { status: 'failed', errorCode: settled.errorCode };
  const { fileName, tasksOpened, tasksTotal, objectsOpened, objectsTotal } = settled.value;
  return { status: 'ok', fileName, tasksOpened, tasksTotal, objectsOpened, objectsTotal };
}

function logOutcome(ctx: OpsContext, trigger: BackupTrigger, outcome: RestoreDrillOutcome): void {
  const fields = { [ATTRIBUTES.backupOperation]: 'restore_drill', [ATTRIBUTES.backupTrigger]: trigger, [ATTRIBUTES.backupStatus]: outcome.status };
  if (outcome.status === 'failed') ctx.log.error({ ...fields, [ATTRIBUTES.backupErrorCode]: outcome.errorCode }, 'restore drill failed');
  else if (outcome.status === 'ok') ctx.log.info({ ...fields, tasks_opened: outcome.tasksOpened, tasks_total: outcome.tasksTotal, objects_opened: outcome.objectsOpened, objects_total: outcome.objectsTotal }, 'restore drill complete');
  else ctx.log.warn(fields, 'restore drill did not run: another process holds the backup lock');
}

export async function runRestoreDrill(ctx: OpsContext, input: { readonly trigger: BackupTrigger; readonly signal: AbortSignal }): Promise<RestoreDrillOutcome> {
  const { trigger, signal } = input;
  return withSpan(SPAN_NAMES.backupRestoreDrill, { ...OPS_SPAN, [ATTRIBUTES.backupTrigger]: trigger }, async (span) => {
    const locked = await ctx.ops.withBackupLock(async () => {
      const settings = await ctx.ops.readBackupDestinationForOps();
      span.setAttribute(ATTRIBUTES.backupDestinationKind, settings.kind);
      const run = await ctx.ops.startBackupRun({ operation: 'restore_drill', trigger, destinationKind: settings.kind }, ctx.clock.now());
      const settled = await settle(() => executeRestoreDrill(ctx, { destination: () => ctx.openDestination(settings), signal }));
      await ctx.ops.finishBackupRun(
        run.id,
        settled.ok
          ? { ok: true, fileName: settled.value.fileName, sizeBytes: settled.value.sizeBytes, sha256: settled.value.sha256, details: settled.value.details }
          : { ok: false, errorCode: settled.errorCode },
        ctx.clock.now(),
      );
      return outcomeOf(settled);
    });
    const outcome: RestoreDrillOutcome = locked.status === 'busy' ? { status: 'busy' } : locked.value;
    span.setAttribute(ATTRIBUTES.backupStatus, outcome.status);
    if (outcome.status === 'failed') span.setAttribute(ATTRIBUTES.backupErrorCode, outcome.errorCode);
    logOutcome(ctx, trigger, outcome);
    return outcome;
  });
}
