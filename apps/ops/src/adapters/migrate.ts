import { ATTRIBUTES, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { inspectDatabase, installQueueSchema, migrateDatabase, queueSchemaIsBehind, readQueueSchemaState } from '@physalis/core';
import type { MigrationOutcome } from '../migrate/command.ts';
import type { OpsContext } from './context.ts';
import { OPS_SPAN, runBackup } from './run-backup.ts';

const SPAN_STATUS = { migrated: 'ok', up_to_date: 'ok', backup_failed: 'failed', busy: 'busy' } as const satisfies Record<MigrationOutcome['status'], string>;

export async function migrateWithBackup(ctx: OpsContext, signal: AbortSignal): Promise<MigrationOutcome> {
  return withSpan(SPAN_NAMES.backupMigrate, OPS_SPAN, async (span) => {
    const outcome = await migrate(ctx, signal);
    span.setAttribute(ATTRIBUTES.backupStatus, SPAN_STATUS[outcome.status]);
    if (outcome.status === 'backup_failed') span.setAttribute(ATTRIBUTES.backupErrorCode, outcome.errorCode);
    ctx.log.info({ [ATTRIBUTES.backupStatus]: outcome.status }, 'migration complete');
    return outcome;
  });
}

async function migrate(ctx: OpsContext, signal: AbortSignal): Promise<MigrationOutcome> {
  const state = await inspectDatabase(ctx.databaseUrl, ctx.migrationsFolder);
  const pending = state.pending.length;
  if (state.isNew) {
    await migrateAndInstallQueue(ctx);
    return { status: 'migrated', pending, backup: 'none' };
  }
  if (pending === 0 && !queueSchemaIsBehind(await readQueueSchemaState(ctx.databaseUrl))) {
    await installQueueSchema(ctx.databaseUrl, undefined, ctx.log);
    return { status: 'up_to_date' };
  }

  const backup = await runBackup(ctx, { trigger: 'pre_migration', signal });
  if (backup.status === 'busy') return { status: 'busy' };
  if (backup.status === 'failed') return { status: 'backup_failed', errorCode: backup.errorCode };
  await migrateAndInstallQueue(ctx);
  return { status: 'migrated', pending, backup: 'done' };
}

async function migrateAndInstallQueue(ctx: OpsContext): Promise<void> {
  await migrateDatabase(ctx.databaseUrl, ctx.migrationsFolder);
  await installQueueSchema(ctx.databaseUrl, undefined, ctx.log);
}
