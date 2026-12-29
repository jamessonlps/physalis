import { BackupOverview } from '@physalis/contracts';

export const BACKUP_POLL_MS = 60_000;

export const BACKUP_VALIDATION_POLL_MS = 3_000;

export function backupRefetchInterval(overview: Pick<BackupOverview, 'validation'> | undefined): number {
  return overview?.validation.status === 'pending' ? BACKUP_VALIDATION_POLL_MS : BACKUP_POLL_MS;
}
