import type {
  BackupOverviewState,
  ExecutionContextInput,
  SealedBackupDestinationInput,
} from '@physalis/contracts';

import type { BackupLockResult, BackupSnapshot, BackupStateForOps, RequestDestinationValidationResult, UpdateBackupDestinationResult } from './results.ts';
import type { BackupDestinationForOps, DestinationValidationResult, FinishBackupRunInput, StartBackupRunInput } from './backup.ts';

export interface BackupCore {
  getBackupOverview(context: ExecutionContextInput, now: Date): Promise<BackupOverviewState>;
  checkBackupAccess(context: ExecutionContextInput): Promise<void>;
  getBackupSealingKey(context: ExecutionContextInput): Promise<string | null>;
  updateBackupDestination(context: ExecutionContextInput, input: SealedBackupDestinationInput, idempotencyKey: string, now: Date): Promise<UpdateBackupDestinationResult>;
  requestDestinationValidation(context: ExecutionContextInput, idempotencyKey: string, now: Date): Promise<RequestDestinationValidationResult>;
}

export interface BackupOpsCore {
  startBackupRun(input: StartBackupRunInput, now: Date): Promise<{ readonly id: string }>;
  finishBackupRun(runId: string, input: FinishBackupRunInput, now: Date): Promise<void>;
  withBackupLock<T>(fn: () => Promise<T>): Promise<BackupLockResult<T>>;
  publishOpsKey(publicKey: string, keyId: string, now: Date): Promise<void>;
  recordOpsHeartbeat(now: Date): Promise<void>;
  takeDestinationValidationRequest(now: Date): Promise<{ readonly requestedAt: Date } | null>;
  recordDestinationValidation(result: DestinationValidationResult, now: Date): Promise<boolean>;
  readBackupDestinationForOps(): Promise<BackupDestinationForOps>;
  withBackupSnapshot<T>(fn: (snapshot: BackupSnapshot) => Promise<T>, options?: { readonly signal?: AbortSignal; readonly statementTimeoutMs?: number }): Promise<T>;
  readBackupStateForOps(now: Date): Promise<BackupStateForOps>;
  closeOrphanedRuns(now: Date): Promise<number>;
  discardRunningRuns(): Promise<number>;
  readKeyStateForOps(): Promise<{ readonly publishedKeyId: string | null; readonly sealedSecret: string | null }>;
  commitKeyRotation(
    input: { readonly expectedSealedSecret: string | null; readonly sealedSecret: string | null; readonly publicKey: string; readonly keyId: string },
    now: Date,
  ): Promise<boolean>;
}

export type BackupOps = BackupOpsCore;
