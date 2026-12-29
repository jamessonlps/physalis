import {
  BACKUP_DESTINATION_KINDS,
  BACKUP_OPERATIONS,
  BACKUP_RUN_STATUSES,
  BACKUP_TRIGGERS,
  BACKUP_VALIDATION_STATUSES,
} from '@physalis/contracts';
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, index, jsonb, pgEnum, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { primaryId } from './columns.ts';

export { BACKUP_DESTINATION_KINDS, BACKUP_OPERATIONS, BACKUP_RUN_STATUSES, BACKUP_TRIGGERS, BACKUP_VALIDATION_STATUSES };
export const backupOperation = pgEnum('backup_operation', BACKUP_OPERATIONS);
export const backupTrigger = pgEnum('backup_trigger', BACKUP_TRIGGERS);
export const backupRunStatus = pgEnum('backup_run_status', BACKUP_RUN_STATUSES);
export const backupDestinationKind = pgEnum('backup_destination_kind', BACKUP_DESTINATION_KINDS);
export const backupValidationStatus = pgEnum('backup_validation_status', BACKUP_VALIDATION_STATUSES);

export const backupRuns = pgTable(
  'backup_runs',
  {
    id: primaryId(),
    operation: backupOperation('operation').notNull(),
    trigger: backupTrigger('trigger').notNull(),
    status: backupRunStatus('status').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    destinationKind: backupDestinationKind('destination_kind').notNull(),
    fileName: text('file_name'),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    sha256: text('sha256'),
    errorCode: text('error_code'),
    details: jsonb('details').notNull().default(sql`'{}'::jsonb`),
  },
  (t) => [
    index('backup_runs_operation_started_idx').on(t.operation, t.startedAt.desc(), t.id.desc()),
    check('backup_runs_finished_check', sql`(${t.status} = 'running') = (${t.finishedAt} is null)`),
    check('backup_runs_finished_order_check', sql`${t.finishedAt} is null or ${t.finishedAt} >= ${t.startedAt}`),
    check('backup_runs_error_code_check', sql`(${t.status} = 'failed') = (${t.errorCode} is not null)`),
    check('backup_runs_error_code_format_check', sql`${t.errorCode} is null or ${t.errorCode} ~ '^[a-z][a-z0-9_]{0,63}$'`),
    check(
      'backup_runs_artifact_check',
      sql`case ${t.operation}
        when 'backup' then ${t.status} <> 'ok' or (${t.fileName} is not null and ${t.sizeBytes} is not null and ${t.sha256} is not null)
        when 'destination_check' then ${t.fileName} is null and ${t.sizeBytes} is null and ${t.sha256} is null
        else true
      end`,
    ),
    check('backup_runs_file_name_check', sql`${t.fileName} is null or char_length(${t.fileName}) between 1 and 200`),
    check('backup_runs_size_check', sql`${t.sizeBytes} is null or ${t.sizeBytes} >= 0`),
    check('backup_runs_sha256_check', sql`${t.sha256} is null or ${t.sha256} ~ '^[0-9a-f]{64}$'`),
    check('backup_runs_details_check', sql`jsonb_typeof(${t.details}) = 'object'`),
  ],
);

export const backupSettings = pgTable(
  'backup_settings',
  {
    singleton: boolean('singleton').primaryKey().default(true),
    destinationKind: backupDestinationKind('destination_kind').notNull().default('folder'),
    folderPath: text('folder_path').notNull().default(''),
    s3Endpoint: text('s3_endpoint'),
    s3Region: text('s3_region'),
    s3Bucket: text('s3_bucket'),
    s3Prefix: text('s3_prefix'),
    s3ForcePathStyle: boolean('s3_force_path_style'),
    s3AccessKeyId: text('s3_access_key_id'),
    s3SecretSealed: text('s3_secret_sealed'),
    opsPublicKey: text('ops_public_key'),
    opsKeyId: text('ops_key_id'),
    opsHeartbeatAt: timestamp('ops_heartbeat_at', { withTimezone: true }),
    validationStatus: backupValidationStatus('validation_status').notNull().default('never'),
    validationRequestedAt: timestamp('validation_requested_at', { withTimezone: true }),
    validationTakenAt: timestamp('validation_taken_at', { withTimezone: true }),
    validatedAt: timestamp('validated_at', { withTimezone: true }),
    validationErrorCode: text('validation_error_code'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('backup_settings_singleton_check', sql`${t.singleton}`),
    check(
      'backup_settings_s3_fields_check',
      sql`num_nonnulls(${t.s3Endpoint}, ${t.s3Region}, ${t.s3Bucket}, ${t.s3Prefix}, ${t.s3ForcePathStyle}, ${t.s3AccessKeyId}, ${t.s3SecretSealed}) in (0, 7)`,
    ),
    check(
      'backup_settings_folder_path_check',
      sql`${t.folderPath} = '' or (char_length(${t.folderPath}) <= 200 and ${t.folderPath} ~ '^[^/\\\\[:cntrl:]]+(/[^/\\\\[:cntrl:]]+)*$' and ${t.folderPath} !~ '(^|/)\\.\\.?(/|$)')`,
    ),
    check('backup_settings_s3_destination_check', sql`${t.destinationKind} <> 's3' or ${t.s3Endpoint} is not null`),
    check('backup_settings_ops_key_check', sql`(${t.opsPublicKey} is null) = (${t.opsKeyId} is null)`),
    check('backup_settings_validation_requested_check', sql`${t.validationStatus} <> 'pending' or ${t.validationRequestedAt} is not null`),
    check('backup_settings_validation_error_check', sql`(${t.validationStatus} = 'failed') = (${t.validationErrorCode} is not null)`),
    check(
      'backup_settings_validation_error_format_check',
      sql`${t.validationErrorCode} is null or ${t.validationErrorCode} ~ '^[a-z][a-z0-9_]{0,63}$'`,
    ),
  ],
);
