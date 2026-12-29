import { checkBackupAccess, getBackupOverview, getBackupSealingKey, requestDestinationValidation, updateBackupDestination } from './backup-settings.ts';
import { closeOrphanedRuns, discardRunningRuns, readBackupStateForOps } from './backup-ops-state.ts';
import {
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
} from './backup-ops.ts';
import { withBackupSnapshot } from './backup-snapshot.ts';
import type { BackupCore, BackupOpsCore } from '../domain/port.ts';
import type { CoreDeps } from '../../../shared/persistence/index.ts';

export function createBackupCore({ db }: Pick<CoreDeps, 'db'>): BackupCore {
  return {
    getBackupOverview: (context, now) => getBackupOverview(db, context, now),
    checkBackupAccess: (context) => checkBackupAccess(db, context),
    getBackupSealingKey: (context) => getBackupSealingKey(db, context),
    updateBackupDestination: (context, input, idempotencyKey, now) => updateBackupDestination(db, context, input, idempotencyKey, now),
    requestDestinationValidation: (context, idempotencyKey, now) => requestDestinationValidation(db, context, idempotencyKey, now),
  };
}

export function createBackupOpsCore({ db }: Pick<CoreDeps, 'db'>): BackupOpsCore {
  return {
    startBackupRun: (input, now) => startBackupRun(db, input, now),
    finishBackupRun: (runId, input, now) => finishBackupRun(db, runId, input, now),
    withBackupLock: (fn) => withBackupLock(db, fn),
    publishOpsKey: (publicKey, keyId, now) => publishOpsKey(db, publicKey, keyId, now),
    recordOpsHeartbeat: (now) => recordOpsHeartbeat(db, now),
    takeDestinationValidationRequest: (now) => takeDestinationValidationRequest(db, now),
    recordDestinationValidation: (result, now) => recordDestinationValidation(db, result, now),
    readBackupDestinationForOps: () => readBackupDestinationForOps(db),
    withBackupSnapshot: (fn, options) => withBackupSnapshot(db, fn, options),
    readBackupStateForOps: (now) => readBackupStateForOps(db, now),
    closeOrphanedRuns: (now) => closeOrphanedRuns(db, now),
    discardRunningRuns: () => discardRunningRuns(db),
    readKeyStateForOps: () => readKeyStateForOps(db),
    commitKeyRotation: (input, now) => commitKeyRotation(db, input, now),
  };
}
