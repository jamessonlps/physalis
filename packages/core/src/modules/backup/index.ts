export type { BackupDestinationForOps, FinishBackupRunInput } from './domain/backup.ts';
export type { BackupCore, BackupOps, BackupOpsCore } from './domain/port.ts';
export {
  assertRestoreDatabaseName,
  RESTORE_DATABASE_PATTERN,
  RESTORE_DATABASE_PREFIX,
  restoreDatabaseRefusal,
} from './domain/restore-database.ts';
export { closeOrphanedRuns, discardRunningRuns, readBackupStateForOps } from './persistence/backup-ops-state.ts';
export {
  commitKeyRotation,
  finishBackupRun,
  publishOpsKey,
  readBackupDestinationForOps,
  readKeyStateForOps,
  recordDestinationValidation,
  recordOpsHeartbeat,
  startBackupRun,
  takeDestinationValidationRequest,
  withBackupLock,
} from './persistence/backup-ops.ts';
export {
  checkBackupAccess,
  getBackupOverview,
  getBackupSealingKey,
  requestDestinationValidation,
  updateBackupDestination,
} from './persistence/backup-settings.ts';
export { readTableCounts, withBackupSnapshot } from './persistence/backup-snapshot.ts';
export { createBackupCore, createBackupOpsCore } from './persistence/factory.ts';
export {
  inspectDatabase,
  isEmptyDatabase,
  listPendingMigrations,
  migrateDatabase,
} from './persistence/migrate-database.ts';
