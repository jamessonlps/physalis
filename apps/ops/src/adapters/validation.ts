import type { DestinationCheck } from '@physalis/backup';
import type { BackupDestinationForOps } from '@physalis/core';
import { ATTRIBUTES, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { errorCodeOf } from '../errors.ts';
import type { OpsContext } from './context.ts';
import { OPS_SPAN } from './run-backup.ts';

async function checkDestination(ctx: OpsContext, settings: BackupDestinationForOps): Promise<DestinationCheck> {
  try {
    return await ctx.openDestination(settings).check();
  } catch (error) {
    return { ok: false, code: errorCodeOf(error) };
  }
}

export async function processValidationRequest(ctx: OpsContext): Promise<void> {
  const request = await ctx.ops.takeDestinationValidationRequest(ctx.clock.now());
  if (request === null) return;
  const settings = await ctx.ops.readBackupDestinationForOps();
  const run = await ctx.ops.startBackupRun({ operation: 'destination_check', trigger: 'manual', destinationKind: settings.kind }, ctx.clock.now());
  const check = await withSpan(SPAN_NAMES.backupDestinationCheck, { ...OPS_SPAN, [ATTRIBUTES.backupDestinationKind]: settings.kind }, async (span) => {
    const result = await checkDestination(ctx, settings);
    span.setAttribute(ATTRIBUTES.backupStatus, result.ok ? 'ok' : 'failed');
    if (!result.ok) span.setAttribute(ATTRIBUTES.backupErrorCode, result.code);
    return result;
  });
  const now = ctx.clock.now();
  if (check.ok) {
    await ctx.ops.recordDestinationValidation({ requestedAt: request.requestedAt, ok: true }, now);
    await ctx.ops.finishBackupRun(run.id, { ok: true }, now);
  } else {
    await ctx.ops.recordDestinationValidation({ requestedAt: request.requestedAt, ok: false, errorCode: check.code }, now);
    await ctx.ops.finishBackupRun(run.id, { ok: false, errorCode: check.code }, now);
  }
  ctx.log.info({ [ATTRIBUTES.backupDestinationKind]: settings.kind, [ATTRIBUTES.backupStatus]: check.ok ? 'ok' : 'failed' }, 'destination validated');
}
