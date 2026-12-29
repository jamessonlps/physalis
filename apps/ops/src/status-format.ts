import type { BackupReason, BackupRunSummary } from '@physalis/contracts';
import type { BackupStateForOps } from '@physalis/core';
import { DEFAULT_TIME_ZONE, formatBytes, formatDateTime } from './format.ts';

const LEVELS = { ok: 'all up to date', warning: 'warning', error: 'error' } as const;

const REASONS: Record<BackupReason, string> = {
  no_backup_yet: 'no successful backup yet',
  backup_overdue: 'the last successful backup is more than 36 hours old',
  last_backup_failed: 'the last backup attempt failed',
  no_restore_drill_yet: 'no restore drill yet',
  restore_drill_overdue: 'the last restore drill is more than 35 days old',
  last_restore_drill_failed: 'the last restore drill failed',
  service_stopped: 'the backup service is stopped (no signal for more than 5 minutes)',
  destination_not_validated: 'access to the destination is not validated',
};

const DESTINATIONS = { folder: 'folder', s3: 'S3' } as const;

const VALIDATIONS = { never: 'never requested', pending: 'requested, waiting for the service', ok: 'approved', failed: 'rejected' } as const;

function runText(run: BackupRunSummary | null, timeZone: string): string {
  if (run === null) return 'never';
  const when = formatDateTime(new Date(run.startedAt), timeZone);
  if (run.status === 'running') return `${when}, running`;
  if (run.status === 'failed') return `${when}, failed (${String(run.errorCode)})`;
  return `${when}, ok${run.sizeBytes === null ? '' : `, ${formatBytes(run.sizeBytes)}`}`;
}

export function formatStatus(state: BackupStateForOps, timeZone: string = DEFAULT_TIME_ZONE): string {
  const { overview } = state;
  const lines = [`Physalis backup: ${LEVELS[overview.evaluation.level]}`];
  for (const reason of overview.evaluation.reasons) lines.push(`  - ${REASONS[reason]}`);
  lines.push(`Last backup: ${runText(overview.lastBackup, timeZone)}`);
  lines.push(`Last restore drill: ${runText(overview.lastRestoreDrill, timeZone)}`);
  lines.push(`Destination: ${DESTINATIONS[overview.destination.kind]}`);
  const { validation } = overview;
  const validated = validation.validatedAt === null ? '' : ` at ${formatDateTime(new Date(validation.validatedAt), timeZone)}`;
  const code = validation.errorCode === null ? '' : ` (${validation.errorCode})`;
  lines.push(`Destination validation: ${VALIDATIONS[validation.status]}${validated}${code}`);
  lines.push(
    state.heartbeatAt === null
      ? 'Backup service: never gave a sign of life'
      : `Backup service: ${overview.serviceActive ? 'active' : 'stopped'}, last signal at ${formatDateTime(state.heartbeatAt, timeZone)}`,
  );
  return `${lines.join('\n')}\n`;
}
