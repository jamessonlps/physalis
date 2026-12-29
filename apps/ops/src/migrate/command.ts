import type { BackupErrorCode } from '@physalis/contracts';

export type MigrationOutcome =
  | { readonly status: 'up_to_date' }
  | { readonly status: 'migrated'; readonly pending: number; readonly backup: 'done' | 'none' }
  | { readonly status: 'backup_failed'; readonly errorCode: BackupErrorCode }
  | { readonly status: 'busy' };

export interface MigrationReport {
  readonly exitCode: number;
  readonly message: string;
}

export function describeMigration(outcome: MigrationOutcome): MigrationReport {
  switch (outcome.status) {
    case 'up_to_date':
      return { exitCode: 0, message: 'The database is already up to date. Nothing to migrate.\n' };
    case 'migrated':
      return {
        exitCode: 0,
        message:
          outcome.pending === 0
            ? 'Backup made. No database migration; the queue schema was updated.\n'
            : `${outcome.backup === 'done' ? 'Backup made.' : 'New database: nothing to protect, no backup.'} Migrations applied: ${String(outcome.pending)}.\n`,
      };
    case 'backup_failed':
      return { exitCode: 1, message: `The backup before the migration failed (${outcome.errorCode}). The database was not migrated.\n` };
    case 'busy':
      return { exitCode: 3, message: 'Busy: another backup is in progress, so the backup before the migration could not run. The database was not migrated.\n' };
  }
}
