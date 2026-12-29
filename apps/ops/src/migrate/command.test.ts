import { describe, expect, it } from 'vitest';
import { describeMigration, type MigrationOutcome } from './command.ts';

describe('migration report', () => {
  it.each<[string, MigrationOutcome, number, string]>([
    ['database up to date', { status: 'up_to_date' }, 0, 'The database is already up to date. Nothing to migrate.\n'],
    ['migrated with a backup', { status: 'migrated', pending: 2, backup: 'done' }, 0, 'Backup made. Migrations applied: 2.\n'],
    ['only the queue schema was updated, with a backup', { status: 'migrated', pending: 0, backup: 'done' }, 0, 'Backup made. No database migration; the queue schema was updated.\n'],
    ['migrated a new database, without a backup', { status: 'migrated', pending: 9, backup: 'none' }, 0, 'New database: nothing to protect, no backup. Migrations applied: 9.\n'],
    ['the backup failed', { status: 'backup_failed', errorCode: 'folder_unavailable' }, 1, 'The backup before the migration failed (folder_unavailable). The database was not migrated.\n'],
    ['another backup holds the lock', { status: 'busy' }, 3, 'Busy: another backup is in progress, so the backup before the migration could not run. The database was not migrated.\n'],
  ])('[ops:migrate-output] %s', (_name, outcome, exitCode, message) => {
    expect(describeMigration(outcome)).toEqual({ exitCode, message });
  });
});
