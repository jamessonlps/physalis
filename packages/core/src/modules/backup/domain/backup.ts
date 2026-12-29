import {
  BackupDestinationKind,
  BackupErrorCode,
  BackupOperation,
  BackupTrigger,
  SealedBackupDestinationInput,
  type BackupEvaluation,
  type BackupReason,
  type BackupValidationStatus,
} from '@physalis/contracts';
import { z } from 'zod';
import { parseOrFail } from '../../../shared/domain/index.ts';

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const BACKUP_OVERDUE_MS = 36 * HOUR_MS;
export const RESTORE_DRILL_OVERDUE_MS = 35 * DAY_MS;
export const HEARTBEAT_MAX_AGE_MS = 5 * MINUTE_MS;
export const VALIDATION_TAKE_TIMEOUT_MS = 10 * MINUTE_MS;

export const UPDATE_BACKUP_DESTINATION_OPERATION = 'update_backup_destination';

export const REQUEST_DESTINATION_VALIDATION_OPERATION = 'request_backup_destination_validation';

export interface BackupHistory {
  readonly lastOkAt: Date | null;
  readonly lastFailed: boolean;
}

export interface BackupEvaluationState {
  readonly backup: BackupHistory;
  readonly restoreDrill: BackupHistory;
  readonly heartbeatAt: Date | null;
  readonly validationStatus: BackupValidationStatus;
}

function olderThan(at: Date, limitMs: number, now: Date): boolean {
  return now.getTime() - at.getTime() > limitMs;
}

export function isServiceActive(heartbeatAt: Date | null, now: Date): boolean {
  return heartbeatAt !== null && !olderThan(heartbeatAt, HEARTBEAT_MAX_AGE_MS, now);
}

function historyReasons(
  history: BackupHistory,
  limitMs: number,
  now: Date,
  reasons: { readonly none: BackupReason; readonly overdue: BackupReason; readonly failed: BackupReason },
): BackupReason[] {
  const found: BackupReason[] = [];
  if (history.lastOkAt === null) found.push(reasons.none);
  else if (olderThan(history.lastOkAt, limitMs, now)) found.push(reasons.overdue);
  if (history.lastFailed) found.push(reasons.failed);
  return found;
}

export function evaluateBackup(state: BackupEvaluationState, now: Date): BackupEvaluation {
  const reasons: BackupReason[] = [
    ...historyReasons(state.backup, BACKUP_OVERDUE_MS, now, {
      none: 'no_backup_yet',
      overdue: 'backup_overdue',
      failed: 'last_backup_failed',
    }),
    ...historyReasons(state.restoreDrill, RESTORE_DRILL_OVERDUE_MS, now, {
      none: 'no_restore_drill_yet',
      overdue: 'restore_drill_overdue',
      failed: 'last_restore_drill_failed',
    }),
  ];
  if (!isServiceActive(state.heartbeatAt, now)) reasons.push('service_stopped');
  if (state.validationStatus !== 'ok') reasons.push('destination_not_validated');
  const failed = state.backup.lastFailed || state.restoreDrill.lastFailed;
  const level = failed ? 'error' : reasons.length > 0 ? 'warning' : 'ok';
  return { level, reasons };
}

const DETAIL_CODE = /^[a-z][a-z0-9_]{0,63}$/;
const DETAIL_KEY = /^[a-z][a-z0-9_]{0,63}$/;
export const BACKUP_DETAILS_MAX_KEYS = 64;

export const BackupRunDetails = z
  .record(z.string().regex(DETAIL_KEY), z.union([z.number(), z.string().regex(DETAIL_CODE)]))
  .refine((details) => Object.keys(details).length <= BACKUP_DETAILS_MAX_KEYS);
export type BackupRunDetails = z.infer<typeof BackupRunDetails>;

const StartBackupRunInput = z.strictObject({
  operation: BackupOperation,
  trigger: BackupTrigger,
  destinationKind: BackupDestinationKind,
});
export type StartBackupRunInput = z.input<typeof StartBackupRunInput>;

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const FileFields = {
  fileName: z.string().min(1).max(200).optional(),
  sizeBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  sha256: Sha256.optional(),
};

const FinishBackupRunInput = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), ...FileFields, details: BackupRunDetails.optional() }),
  z.strictObject({ ok: z.literal(false), errorCode: BackupErrorCode, ...FileFields, details: BackupRunDetails.optional() }),
]);
export type FinishBackupRunInput = z.input<typeof FinishBackupRunInput>;
export type NormalizedFinishBackupRun = z.output<typeof FinishBackupRunInput>;

export function parseStartBackupRunInput(input: unknown): z.output<typeof StartBackupRunInput> {
  return parseOrFail(StartBackupRunInput, input);
}

export function parseFinishBackupRunInput(input: unknown): NormalizedFinishBackupRun {
  return parseOrFail(FinishBackupRunInput, input);
}

export type NormalizedBackupDestination = z.output<typeof SealedBackupDestinationInput>;

export function parseSealedDestination(input: unknown): NormalizedBackupDestination {
  return parseOrFail(SealedBackupDestinationInput, input);
}

const DestinationValidationResult = z.discriminatedUnion('ok', [
  z.strictObject({ requestedAt: z.date(), ok: z.literal(true) }),
  z.strictObject({ requestedAt: z.date(), ok: z.literal(false), errorCode: BackupErrorCode }),
]);
export type DestinationValidationResult = z.input<typeof DestinationValidationResult>;
export type NormalizedDestinationValidationResult = z.output<typeof DestinationValidationResult>;

export function parseDestinationValidationResult(input: unknown): NormalizedDestinationValidationResult {
  return parseOrFail(DestinationValidationResult, input);
}

export interface S3Fields {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly prefix: string;
  readonly forcePathStyle: boolean;
  readonly accessKeyId: string;
}

export function sameS3Fields(a: S3Fields, b: S3Fields): boolean {
  return (
    a.endpoint === b.endpoint &&
    a.region === b.region &&
    a.bucket === b.bucket &&
    a.prefix === b.prefix &&
    a.forcePathStyle === b.forcePathStyle &&
    a.accessKeyId === b.accessKeyId
  );
}

export type BackupDestinationForOps =
  | { readonly kind: 'folder'; readonly path: string }
  | (S3Fields & { readonly kind: 's3'; readonly secretSealed: string });
