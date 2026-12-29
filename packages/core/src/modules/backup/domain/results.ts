import type {
  BackupOverviewState,
  RequestDestinationValidationResponse,
  UpdateBackupDestinationState,
} from '@physalis/contracts';

export interface UpdateBackupDestinationResult {
  readonly response: UpdateBackupDestinationState;
  readonly replayed: boolean;
}

export interface RequestDestinationValidationResult {
  readonly response: RequestDestinationValidationResponse;
  readonly replayed: boolean;
}

export interface BackupSnapshot {
  readonly snapshotId: string;
  readonly serverVersion: string;
  readonly serverVersionNum: number;
  readonly counts: Readonly<Record<string, number>>;
  readonly lastMigration: { readonly hash: string; readonly createdAt: number };
  readonly files: readonly BackupSnapshotFile[];
}

export interface BackupSnapshotFile {
  readonly key: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

export interface DatabaseMigrationState {
  readonly isNew: boolean;
  readonly pending: readonly string[];
}

export interface OpsRunHistory {
  readonly lastOkAt: Date | null;
  readonly lastFinished: { readonly failed: boolean; readonly finishedAt: Date } | null;
}

export interface BackupStateForOps {
  readonly overview: BackupOverviewState;
  readonly heartbeatAt: Date | null;
  readonly backup: OpsRunHistory;
  readonly restoreDrill: OpsRunHistory;
}

export type BackupLockResult<T> = { readonly status: 'busy' } | { readonly status: 'done'; readonly value: T };
