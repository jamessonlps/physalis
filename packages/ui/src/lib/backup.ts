import { m } from '@physalis/i18n';

export type BackupLevel = 'ok' | 'warning' | 'error';

export type BackupReason =
  | 'no_backup_yet'
  | 'backup_overdue'
  | 'last_backup_failed'
  | 'no_restore_drill_yet'
  | 'restore_drill_overdue'
  | 'last_restore_drill_failed'
  | 'service_stopped'
  | 'destination_not_validated';

export type BackupDestinationKind = 'folder' | 's3';

export type BackupValidationStatus = 'never' | 'pending' | 'ok' | 'failed';

export interface BackupS3Fields {
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  forcePathStyle: boolean;
  accessKeyId: string;
}

export type BackupDestination =
  | { kind: 'folder'; path: string; rootLabel: string | null }
  | ({ kind: 's3'; hasSecret: boolean } & BackupS3Fields);

export type BackupDestinationInput = { kind: 'folder'; path: string } | ({ kind: 's3'; secretAccessKey: string | null } & BackupS3Fields);

export interface FolderListing {
  path: string;
  parent: string | null;
  entries: { name: string; path: string }[];
  truncated: boolean;
}

export type FolderBrowserState =
  | { status: 'idle' }
  | { status: 'loading'; path: string }
  | { status: 'ready'; listing: FolderListing }
  | { status: 'error'; path: string; message: string };

export interface BackupRun {
  status: 'running' | 'ok' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  sizeBytes: number | null;
  destinationKind: BackupDestinationKind;
  errorCode: string | null;
}

export interface BackupValidation {
  status: BackupValidationStatus;
  requestedAt: string | null;
  validatedAt: string | null;
  errorCode: string | null;
}

export interface BackupOverview {
  evaluation: { level: BackupLevel; reasons: BackupReason[] };
  lastBackup: BackupRun | null;
  lastRestoreDrill: BackupRun | null;
  destination: BackupDestination;
  validation: BackupValidation;
  serviceActive: boolean;
}

export type BackupFormField = 'endpoint' | 'region' | 'bucket' | 'prefix' | 'accessKeyId' | 'secretAccessKey';

export const BACKUP_FORM_FIELDS: readonly BackupFormField[] = ['endpoint', 'region', 'bucket', 'prefix', 'accessKeyId', 'secretAccessKey'];

export const BACKUP_LEVEL_LABEL: Record<BackupLevel, string> = {
  ok: m.backup.levelOk,
  warning: m.backup.levelWarning,
  error: m.backup.levelError,
};

export const BACKUP_DESTINATION_LABEL: Record<BackupDestinationKind, string> = {
  folder: m.backup.destinationFolder,
  s3: m.backup.destinationS3,
};

export const BACKUP_REASON_TEXT: Record<BackupReason, string> = {
  no_backup_yet: m.backup.reasonNoBackupYet,
  backup_overdue: m.backup.reasonBackupOverdue,
  last_backup_failed: m.backup.reasonLastBackupFailed,
  no_restore_drill_yet: m.backup.reasonNoRestoreDrillYet,
  restore_drill_overdue: m.backup.reasonRestoreDrillOverdue,
  last_restore_drill_failed: m.backup.reasonLastRestoreDrillFailed,
  service_stopped: m.backup.reasonServiceStopped,
  destination_not_validated: m.backup.reasonDestinationNotValidated,
};

const ERROR_TEXT: Record<string, string> = {
  invalid_credentials: m.backup.errInvalidCredentials,
  bucket_not_found: m.backup.errBucketNotFound,
  access_denied: m.backup.errAccessDenied,
  network_error: m.backup.errNetworkError,
  timeout: m.backup.errTimeout,
  unexpected_response: m.backup.errUnexpectedResponse,
  folder_unavailable: m.backup.errFolderUnavailable,
  rename_busy: m.backup.errRenameBusy,
  backup_not_found: m.backup.errBackupNotFound,
  checksum_mismatch: m.backup.errChecksumMismatch,
  unknown_format: m.backup.errUnknownFormat,
  unsupported_version: m.backup.errUnsupportedVersion,
  wrong_key: m.backup.errWrongKey,
  tampered_file: m.backup.errTamperedFile,
  invalid_manifest: m.backup.errInvalidManifest,
  master_key_unreadable: m.backup.errMasterKeyUnreadable,
  pg_dump_version_mismatch: m.backup.errPgDumpVersionMismatch,
  pg_dump_failed: m.backup.errPgDumpFailed,
  pg_restore_failed: m.backup.errPgRestoreFailed,
  destination_not_configured: m.backup.errDestinationNotConfigured,
  no_backup_found: m.backup.errNoBackupFound,
  count_mismatch: m.backup.errCountMismatch,
  task_read_failed: m.backup.errTaskReadFailed,
  search_miss: m.backup.errSearchMiss,
  api_start_failed: m.backup.errApiStartFailed,
  database_not_empty: m.backup.errDatabaseNotEmpty,
  objects_storage_unavailable: m.backup.errObjectsStorageUnavailable,
  busy: m.backup.errBusy,
  internal: m.backup.errInternal,
};

export function isKnownBackupErrorCode(code: string): boolean {
  return Object.hasOwn(ERROR_TEXT, code);
}

export function backupErrorText(code: string): string {
  return ERROR_TEXT[code] ?? m.backup.errGeneric({ code });
}

export function backupFieldError(field: BackupFormField, code: string): string {
  if (field === 'secretAccessKey') {
    return code === 'required' ? m.backup.fieldSecretRequired : m.backup.fieldSecretInvalid;
  }
  if (field === 'endpoint') return m.backup.fieldEndpoint;
  if (field === 'region') return m.backup.fieldRegion;
  if (field === 'bucket') return m.backup.fieldBucket;
  if (field === 'prefix') return m.backup.fieldPrefix;
  return m.backup.fieldAccessKeyId;
}

export function backupValidationText(validation: BackupValidation): string {
  if (validation.status === 'never') return m.backup.validationNever;
  if (validation.status === 'pending') return m.backup.validationPending;
  if (validation.status === 'ok') return m.backup.validationOk;
  return validation.errorCode === null ? m.backup.validationFailed : backupErrorText(validation.errorCode);
}

export function mainBackupReason(reasons: readonly BackupReason[]): { reason: BackupReason; others: number } | null {
  const [reason] = reasons;
  return reason === undefined ? null : { reason, others: reasons.length - 1 };
}

export const FOLDER_NAME_MAX_LENGTH = 100;
export const FOLDER_PATH_MAX_LENGTH = 200;

export const BACKUP_FOLDER_ROOT_TEXT = m.backup.folderRoot;

export function joinFolderPath(parent: string, name: string): string {
  return parent === '' ? name : `${parent}/${name}`;
}

export type FolderNameCheck = { ok: true; path: string } | { ok: false; error: string };

function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

export function checkNewFolderName(parent: string, rawName: string): FolderNameCheck {
  const name = rawName.trim().normalize('NFC');
  if (name === '') return { ok: false, error: m.backup.folderNameEmpty };
  if (name.includes('/') || name.includes('\\')) return { ok: false, error: m.backup.folderNameSlash };
  if (hasControlCharacter(name)) return { ok: false, error: m.backup.folderNameControl };
  if (name.includes('..')) return { ok: false, error: m.backup.folderNameDots };
  if (name.startsWith('.')) return { ok: false, error: m.backup.folderNameLeadingDot };
  if (name.length > FOLDER_NAME_MAX_LENGTH) return { ok: false, error: m.backup.folderNameTooLong({ max: String(FOLDER_NAME_MAX_LENGTH) }) };
  const path = joinFolderPath(parent, name);
  if (path.length > FOLDER_PATH_MAX_LENGTH) {
    return { ok: false, error: m.backup.folderPathTooLong({ max: String(FOLDER_PATH_MAX_LENGTH) }) };
  }
  return { ok: true, path };
}

export function backupFolderLabel(rootLabel: string | null, path: string): string {
  if (path === '') return BACKUP_FOLDER_ROOT_TEXT;
  if (rootLabel === null) return path;
  return `${rootLabel.replace(/[\\/]+$/u, '')}/${path}`;
}

export function folderCrumbs(path: string): { name: string; path: string }[] {
  if (path === '') return [];
  const names = path.split('/');
  return names.map((name, index) => ({ name, path: names.slice(0, index + 1).join('/') }));
}

export function folderRootName(rootLabel: string | null): string {
  if (rootLabel === null) return BACKUP_FOLDER_ROOT_TEXT;
  const last = rootLabel.split(/[\\/]+/u).findLast((part) => part !== '');
  return last ?? BACKUP_FOLDER_ROOT_TEXT;
}
