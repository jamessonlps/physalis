import type { BackupErrorCode } from '@physalis/contracts';

const MESSAGES: Record<BackupErrorCode, string> = {
  invalid_credentials: 'S3 credentials rejected',
  bucket_not_found: 'the bucket does not exist',
  access_denied: 'access denied by S3',
  network_error: 'network failure while talking to the destination',
  timeout: 'the destination did not respond in time',
  unexpected_response: 'unexpected response from the destination',
  folder_unavailable: 'the destination folder is not available',
  rename_busy: 'the destination file stayed busy',
  backup_not_found: 'the file does not exist in the destination',
  checksum_mismatch: 'the sha256 read does not match the one stored',
  unknown_format: 'unknown file format',
  unsupported_version: 'unsupported format version',
  wrong_key: 'encrypted with another master key',
  tampered_file: 'file tampered with or truncated',
  invalid_manifest: 'invalid manifest',
  master_key_unreadable: 'master key unreadable',
  pg_dump_version_mismatch: 'the pg_dump version does not match the server version',
  pg_dump_failed: 'pg_dump failed',
  pg_restore_failed: 'pg_restore failed',
  destination_not_configured: 'the backup destination is not configured',
  no_backup_found: 'no backup found in the destination',
  count_mismatch: 'the counts of the restored database do not match the manifest',
  task_read_failed: 'could not read the tasks of the restored database',
  search_miss: 'the search did not find the expected item in the restored database',
  api_start_failed: 'the temporary API did not start',
  database_not_empty: 'the destination database is not empty',
  objects_storage_unavailable: 'the attachment storage did not respond or is not configured',
  busy: 'another backup operation is in progress',
  internal: 'internal backup error',
};

export class BackupError extends Error {
  readonly code: BackupErrorCode;

  constructor(code: BackupErrorCode, detail?: string) {
    super(detail === undefined ? MESSAGES[code] : `${MESSAGES[code]}: ${detail}`);
    this.name = 'BackupError';
    this.code = code;
  }
}

export type MasterKeyProblem = 'missing' | 'not_a_file' | 'permissions' | 'size' | 'encoding';

export class MasterKeyError extends BackupError {
  readonly problem: MasterKeyProblem;

  constructor(problem: MasterKeyProblem, detail: string) {
    super('master_key_unreadable', detail);
    this.name = 'MasterKeyError';
    this.problem = problem;
  }
}

export class MasterKeyExistsError extends Error {
  constructor() {
    super('a master key file already exists at this path; it is not overwritten');
    this.name = 'MasterKeyExistsError';
  }
}

export function errnoCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  return typeof error.code === 'string' ? error.code : undefined;
}
