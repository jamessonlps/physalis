import type { BackupErrorCode } from '@physalis/contracts';

export type RunDetails = Record<string, number | string>;

export type BackupRunOutcome =
  | { readonly status: 'ok'; readonly fileName: string; readonly sizeBytes: number; readonly sha256: string; readonly details: RunDetails }
  | { readonly status: 'failed'; readonly errorCode: BackupErrorCode }
  | { readonly status: 'busy' };

export interface BackupArtifacts {
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly details: RunDetails;
}
